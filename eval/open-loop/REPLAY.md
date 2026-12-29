# Closed-loop replay

The shipped twin search and fix-coherence gate, applied by `scripts/replay-closed-loop.ts` to 16 recorded runs from `eval/open-loop/recordings` (a version without them). No model calls: the reports and fix plans are the ones the agents wrote; every candidate was re-measured in the twin and matched the recording.

The loop would have acted on **2 of 16** runs; it leaves the other 14 unchanged (coherent, no search needed, no extra escalation). What the team would have concluded after an escalation is not simulated here.

| Run | Path | Report correct | Recommended fix (recorded) | Fix coherence | Twin search | Recommended fix (closed loop) | Second gate escalates |
| --- | --- | --- | --- | --- | --- | --- | --- |
| cert-expiry 200 | fast path | ✅ | Issue a fresh certificate / credential for inventory-svc → resolved | coherent | not needed | Issue a fresh certificate / credential for inventory-svc → resolved | no |
| **cert-expiry 201** | fast path | ✅ | Roll back C-7538 (deploy v4.2.1 on inventory-svc) → no effect | coherent | 3 tried, 1 added | Issue a fresh certificate / credential for inventory-svc → resolved | no |
| checkout-provider-errors 200 | fast path | ✅ | Fail over payment-provider to the standby provider → resolved | coherent | not needed | Fail over payment-provider to the standby provider → resolved | no |
| **checkout-provider-errors 201** | fast path | ❌ | Fail over payment-provider to the standby provider → resolved | incoherent | 4 tried, 0 added | Fail over payment-provider to the standby provider → resolved | **yes** |
| checkout-timeouts 200 | fast path | ✅ | Roll back C-5247 (deploy v2.14.0 on payments-svc) → resolved | coherent | not needed | Roll back C-5247 (deploy v2.14.0 on payments-svc) → resolved | no |
| checkout-timeouts 201 | fast path | ✅ | Roll back C-9497 (deploy v2.14.0 on payments-svc) → resolved | coherent | not needed | Roll back C-9497 (deploy v2.14.0 on payments-svc) → resolved | no |
| flash-sale-capacity 200 | fast path | ✅ | Roll back C-4892 (config on catalog-svc) → resolved | coherent | not needed | Roll back C-4892 (config on catalog-svc) → resolved | no |
| flash-sale-capacity 201 | fast path | ✅ | Roll back C-7394 (config on catalog-svc) → resolved | coherent | not needed | Roll back C-7394 (config on catalog-svc) → resolved | no |
| orders-db-disk-full 200 | escalated | ✅ | Roll back C-1478 (config on orders-db) → resolved | coherent | not needed | Roll back C-1478 (config on orders-db) → resolved | n/a (already escalated) |
| orders-db-disk-full 201 | escalated | ✅ | Roll back C-5288 (config on orders-db) → resolved | coherent | not needed | Roll back C-5288 (config on orders-db) → resolved | n/a (already escalated) |
| orders-intermittent-503 200 | fast path | ✅ | Roll back C-1503 (deploy v5.2.0 on orders-svc) → resolved | coherent | not needed | Roll back C-1503 (deploy v5.2.0 on orders-svc) → resolved | no |
| orders-intermittent-503 201 | fast path | ✅ | Roll back C-8024 (deploy v5.2.0 on orders-svc) → resolved | coherent | not needed | Roll back C-8024 (deploy v5.2.0 on orders-svc) → resolved | no |
| payment-auth-failures 200 | fast path | ✅ | Rolling restart of payments-svc → resolved | coherent | not needed | Rolling restart of payments-svc → resolved | no |
| payment-auth-failures 201 | fast path | ✅ | Rolling restart of payments-svc → resolved | coherent | not needed | Rolling restart of payments-svc → resolved | no |
| slow-product-pages 200 | fast path | ✅ | Roll back C-1408 (flag inventory.cache_key_v2 on inventory-svc) → resolved | coherent | not needed | Roll back C-1408 (flag inventory.cache_key_v2 on inventory-svc) → resolved | no |
| slow-product-pages 201 | fast path | ✅ | Roll back C-5093 (flag inventory.cache_key_v2 on inventory-svc) → resolved | coherent | not needed | Roll back C-5093 (flag inventory.cache_key_v2 on inventory-svc) → resolved | no |
