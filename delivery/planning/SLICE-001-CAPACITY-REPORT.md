# SLICE-001 capacity report (S1.54)

**Status: measurements, labelled development-qualified. This report changes no setting and proposes no figure as a product target.** It records what one run measured on one machine, and what the Product Owner may decide from it. Release capacity is G2's ([OBSERVABILITY_AND_RECOVERY.md](../../architecture/OBSERVABILITY_AND_RECOVERY.md) §5.2); this is not it.

Measured on 28 November 2026 by `apps/api/test/database/alone/pickup-capacity.db.test.ts` (run with `MELARC_BENCHMARK=1`, the figures written as JSON by `MELARC_BENCHMARK_OUTPUT`; how to repeat it is [DEVELOPMENT.md](../../DEVELOPMENT.md#the-two-build-proof-the-concurrency-run-the-alert-rehearsal-and-the-capacity-measurement)).

## 1. The machine and the method

| Fact| Value|
|---|---|
| Machine| Windows 11 Pro 10.0.26200, Intel Core i7-8750H at 2.2 GHz (12 logical processors), 16,300 MiB; nothing else of this project ran|
| Runtime| Node 24.21.0 (OpenSSL 3.5.8)|
| Server| PostgreSQL 18.6 on x86_64-windows, native, on the same machine|
| Under test| The real application as the database tests run it (in this process, on a pool of one, as the runtime login), called over real HTTP by a client in the same process. **The figures therefore carry the harness's own cost and are an upper bound of the server's time**; they are not the compiled process of [SLICE-000's measurement](SLICE-000-CAPACITY-REPORT.md) and are not comparable with its sign-in figures|
| Scale| **2,000 pickup requests** (a third cancelled); **6 handed-over runs of 5 stops** (30 intakes) for the receiving reads; **10 itemizations**. These are the rows a run of the suites makes in a few minutes, not the launch sizes of §5.2|
| Reads| 150 reads one at a time, then 150 reads 8 at a time, each spread over sixteen officers (a session is allowed 120 requests a minute, so the measurement does not meet its own limit)|

## 2. What was measured

Medians and 95th percentiles, in milliseconds. "At once" is eight reads in flight together; throughput is the reads a second of that stage.

| Read| Answer (bytes)| One at a time, median / p95| 8 at once, median / p95| Reads a second at 8|
|---|---|---|---|---|
| `listPickupRequests`, first page of 50| 68,152| 26 / 33| 86 / 121| 85|
| `listPickupRequests`, page 40 (a cursor far down the list)| 68,058| 17 / 21| 66 / 78| 118|
| `listPickupRequests`, `state=CONFIRMED`| 67,778| 22 / 25| 76 / 88| 102|
| `getQueueSummary`, every queue the session may read| 436| 78 / 106| 272 / 383| 28|
| `listReceivingRuns`, six runs| 2,860| 69 / 147| 186 / 357| 38|
| `listHubIntakes`, 30 intakes| 15,664| 107 / 139| 257 / 303| 31|

**An itemization** (ten orders, one after another, each for a parcel of its own checked in against its photo; the price is the server's): the check of the price (`previewOrder`) took a median of **127 ms** (p95 207) and the save (`itemizeOrder`, which makes the order, freezes the price and writes the commitment, the audit and the events) a median of **1,578 ms** (p95 1,751; 1,357 to 1,751 over the ten). Read against [§3.2](../../architecture/OBSERVABILITY_AND_RECOVERY.md#32-the-provisional-launch-thresholds): a critical write is a SEV-2 only above **5 s** at the 95th percentile for ten minutes, so this one stands at about a third of it on a laptop with the harness beside it. It is the slowest thing measured and the one the next measurement should go to first (a save does a good deal in one transaction: the locks, the configuration's fingerprint, the freeze and the commitment).

## 3. What was not measured, and why

- **The evidence burst.** It needs the object store the launch uses; a stand-in of the store would measure the stand-in. The launch store is G2's.
- **The rider's reconnect after a day offline.** It needs the Rider app, which is SLICE-016's; the sign-in it ends with is measured by SLICE-000 (S0.65).
- **The launch sizes** of §5.2 and the load-and-resilience scenarios of §5.5: release capacity is G2's.

## 4. Findings for the Product Owner

1. **`getQueueSummary` is the dearest read** (78 ms at one, 272 ms at eight) because it asks every queue. It is the read the shell makes on every change of page, so it is the one whose cost multiplies with the number of people at the hub. Nothing is wrong at this size; it is the figure to watch, and its 3-second bound per count stays ([`AC-QSUM-13`](../../features/operations/global-lookup.md)).
2. **The pages of requests do not slow as the list is walked** (page 40 is faster than page 1 here, the cache being warm): the cursor is by position, not by offset, and the figures say so.
3. **The save of an order is about 1.6 s.** No target of the document is near it, and no setting is proposed; if the owner wants it faster before launch, the measurement of where the time goes is the first task.
4. These figures are **a floor of knowledge, not a promise**: no retained document sets a latency target for these operations beyond the alert thresholds of §3.2, and none is asserted here.
