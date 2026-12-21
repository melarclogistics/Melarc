/**
 * The alerts of the credential path and the attestation trust data, as rules a machine can evaluate (S0.68; OBSERVABILITY_AND_RECOVERY.md
 * section 3, the table; section 3.1, severity; section 3.2, the thresholds; section 3.2a, the minimum of provider attempts). They read
 * what the private metrics endpoints serve, the API's, the delivery worker's and the attestation verifier's, as a history of scrapes,
 * and say which alerts fire. Which tool evaluates them in production, and where a page goes, is release gate G3's; these are the rules
 * that tool is given, and the rehearsal runs them on the real processes' readings.
 *
 * Every number is the document's, and `alert-rules.test.ts` holds the rules to the document's text. Every series is the catalogue's
 * (`metric-catalogue.ts`) or the verifier's (`Telemetry.kt`), and no rule reads a label that could identify anyone: there is none.
 */

/** One reading of every series a process serves, keyed by its name and labels as the exposition writes them (`name{a="x"}`). */
export interface Scrape {
  /** When it was read, in milliseconds. */
  readonly at: number;
  /** The process it was read from: the oldest verifier instance is what the trust-data rule judges. */
  readonly instance: string;
  readonly samples: ReadonlyMap<string, number>;
}

export type Severity = 'SEV-1' | 'SEV-2' | 'SEV-3';

export interface AlertRule {
  /** The rule's own name. */
  readonly id: string;
  /** The row of the alert table it implements. */
  readonly alert:
    | 'Credential delivery'
    | 'Text messages'
    | 'Provider down'
    | 'Attestation trust data aging'
    | 'Failure backstop'
    | 'Delivery day end'
    | 'Evidence scanner'
    | 'Pickup and hub'
    | 'Vendor administration'
    | 'Identity administration'
    | 'Delivery loads'
    | 'Delivery notices';
  readonly severity: Severity;
  /** What firing means, for the person who is paged. Never a value of a series. */
  readonly summary: string;
  /** The runbook section of OBSERVABILITY_AND_RECOVERY.md section 4 the response is. */
  readonly runbook:
    '§4.1' | '§4.3' | '§4.3a' | '§4.3b' | '§4.3c' | '§4.3d' | '§4.3e' | '§4.3f' | '§4.3g';
  /**
   * The figure, or the condition, is a **provisional launch default** of the task that wrote it (SLICE-002, Batch 12, Part E; OBSERVABILITY_AND_RECOVERY.md section 3.2): a technical reading under `MSC-DEC-217` that awaits the
   * Product Owner and telemetry, and **may not be recalibrated in a direction that relaxes a Product target**. A rule the owner has confirmed carries no such mark.
   */
  readonly provisional?: true;
  fires(history: readonly Scrape[]): boolean;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** Parses the Prometheus text exposition into its samples: comments and blank lines skipped, every value a number. */
export function parseExposition(text: string): Map<string, number> {
  const samples = new Map<string, number>();
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.startsWith('#')) continue;
    const space = trimmed.lastIndexOf(' ');
    const key = trimmed.slice(0, space);
    const value = Number(trimmed.slice(space + 1));
    if (space <= 0 || !Number.isFinite(value))
      throw new Error('a line of the exposition is not a sample');
    samples.set(key, value);
  }
  return samples;
}

/** The sum of every series of `name` whose labels include `match`, in one scrape. */
function total(scrape: Scrape, name: string, match: Readonly<Record<string, string>> = {}): number {
  let sum = 0;
  for (const [key, value] of scrape.samples) {
    const brace = key.indexOf('{');
    const series = brace < 0 ? key : key.slice(0, brace);
    if (series !== name) continue;
    const labels = brace < 0 ? '' : key.slice(brace);
    if (Object.entries(match).every(([label, wanted]) => labels.includes(`${label}="${wanted}"`)))
      sum += value;
  }
  return sum;
}

/** The scrapes of one instance, in time order. */
function byInstance(history: readonly Scrape[]): Map<string, Scrape[]> {
  const instances = new Map<string, Scrape[]>();
  for (const scrape of [...history].sort((a, b) => a.at - b.at)) {
    const list = instances.get(scrape.instance) ?? [];
    list.push(scrape);
    instances.set(scrape.instance, list);
  }
  return instances;
}

/**
 * How much a counter grew over the last `windowMs` of one instance's scrapes: the latest reading less the latest one at or before the
 * window's start (or the first reading, when the history is shorter). A fall is a restart, after which the counter grew from zero.
 */
function increase(
  scrapes: readonly Scrape[],
  read: (scrape: Scrape) => number,
  windowMs: number,
): number {
  const last = scrapes.at(-1);
  if (last === undefined) return 0;
  const start = last.at - windowMs;
  const base = scrapes.filter((scrape) => scrape.at <= start).at(-1) ?? scrapes[0];
  if (base === undefined || base === last) return 0;
  let grown = 0;
  let previous = read(base);
  for (const scrape of scrapes.filter((entry) => entry.at > base.at)) {
    const value = read(scrape);
    grown += value >= previous ? value - previous : value;
    previous = value;
  }
  return grown;
}

/** Whether `condition` held at every reading of the last `durationMs`, and the readings reach back that far. */
function sustained(
  scrapes: readonly Scrape[],
  condition: (scrape: Scrape) => boolean,
  durationMs: number,
): boolean {
  const last = scrapes.at(-1);
  if (last === undefined) return false;
  const start = last.at - durationMs;
  const first = scrapes[0];
  if (first === undefined || first.at > start) return false;
  return scrapes.filter((scrape) => scrape.at >= start).every(condition);
}

const anyInstance = (history: readonly Scrape[], test: (scrapes: Scrape[]) => boolean): boolean =>
  [...byInstance(history).values()].some(test);

/**
 * How much a counter grew over the last `windowMs` **across the whole service**: the sum of each instance's own growth, the window ending at the latest reading of any instance (the review of 6 December 2026, finding 7: a figure
 * that the document states for the service, such as five or more stale decisions in 15 minutes, is the service's, and three counted by one process and two by another are five). An instance that has said nothing for a whole
 * window has counted nothing in it, and a counter that fell is a restart, as in `increase`.
 */
function serviceIncrease(
  history: readonly Scrape[],
  read: (scrape: Scrape) => number,
  windowMs: number,
): number {
  const now = history.reduce((latest, scrape) => Math.max(latest, scrape.at), 0);
  let grown = 0;
  for (const scrapes of byInstance(history).values()) {
    const last = scrapes.at(-1);
    if (last === undefined || last.at < now - windowMs) continue;
    grown += increase(scrapes, read, windowMs);
  }
  return grown;
}

const AGE = 'credential_delivery_oldest_due_age_seconds';
const age = (scrape: Scrape): number => total(scrape, AGE);
const hasAge = (scrape: Scrape): boolean => [...scrape.samples.keys()].some((key) => key === AGE);

const TEXT_AGE = 'notification_oldest_due_age_seconds';
const textAge = (scrape: Scrape): number => total(scrape, TEXT_AGE);
const hasTextAge = (scrape: Scrape): boolean =>
  [...scrape.samples.keys()].some((key) => key === TEXT_AGE);

/** The attempts to send a business text, and the ones that did not go well: refused, answered by nothing that could be read, or given up. */
const TEXT_FAILURES = ['REJECTED', 'RETRY', 'SCHEDULE_EXHAUSTED'] as const;
const textFailures = (scrape: Scrape): number =>
  TEXT_FAILURES.reduce(
    (sum, result) => sum + total(scrape, 'notification_sends_total', { result }),
    0,
  );
const textAttempts = (scrape: Scrape): number =>
  total(scrape, 'notification_sends_total', { result: 'SENT' }) + textFailures(scrape);
/** The envelopes that went to the dead letter for a reason other than scope: an event no message answers, or a relay that gave up. */
const DEAD_OUTCOMES = ['UNKNOWN_EVENT', 'SCHEDULE_EXHAUSTED'] as const;
const deadLettered = (scrape: Scrape): number =>
  DEAD_OUTCOMES.reduce(
    (sum, outcome) => sum + total(scrape, 'notification_relay_total', { outcome }),
    0,
  );

/** Provider answers of one channel: what counts as an attempt and what counts as a failure (a rejection or a timeout). */
const PROVIDER_FAILURES = ['REJECTED', 'UNKNOWN'] as const;
const attemptsOf =
  (channel: string) =>
  (scrape: Scrape): number =>
    ['ACCEPTED', ...PROVIDER_FAILURES].reduce(
      (sum, result) =>
        sum + total(scrape, 'credential_delivery_attempts_total', { channel, result }),
      0,
    );
const failuresOf =
  (channel: string) =>
  (scrape: Scrape): number =>
    PROVIDER_FAILURES.reduce(
      (sum, result) =>
        sum + total(scrape, 'credential_delivery_attempts_total', { channel, result }),
      0,
    );
const successesOf =
  (channel: string) =>
  (scrape: Scrape): number =>
    total(scrape, 'credential_delivery_attempts_total', { channel, result: 'ACCEPTED' });

/**
 * The failures since the last success, read from counters: the failures counted after the last scrape in which a success was. A
 * scrape that saw both cannot say which came last, so its failures are not counted: the count is never more than the true run, and
 * the tripwire may fire one scrape late but never on a run that a success broke.
 */
function failuresSinceSuccess(scrapes: readonly Scrape[], channel: string): number {
  let run = 0;
  for (let index = 1; index < scrapes.length; index += 1) {
    const before = scrapes[index - 1];
    const now = scrapes[index];
    if (before === undefined || now === undefined) continue;
    const succeeded = successesOf(channel)(now) !== successesOf(channel)(before);
    const failed = Math.max(0, failuresOf(channel)(now) - failuresOf(channel)(before));
    run = succeeded ? 0 : run + failed;
  }
  return run;
}

/** The hubs the day-end lane could not judge at its latest check, and the lane's checks by outcome. */
const DAY_END_UNJUDGED = 'delivery_day_end_unjudged_hubs';
const dayEndChecks = (scrape: Scrape, outcome?: string): number =>
  total(scrape, 'delivery_day_end_runs_total', outcome === undefined ? {} : { outcome });
/**
 * Whether two checks were missed: the lane checks at the worker's start and every 15 minutes (`DELIVERY_DAY_END_INTERVAL_MINUTES`), so a worker that is alive and has completed no check of either outcome for 30
 * minutes has missed two.
 */
const dayEndMissed = (scrapes: readonly Scrape[]): boolean => {
  const last = scrapes.at(-1);
  const first = scrapes[0];
  if (last === undefined || first === undefined || !hasAge(last)) return false;
  if (first.at > last.at - 30 * MINUTE) return false;
  return increase(scrapes, (scrape) => dayEndChecks(scrape), 30 * MINUTE) === 0;
};
/**
 * The failed checks since the last clean one, read from counters. A check failed when it raised, or when it ran to its end and left a run it could not expire; a check that ran to its end and left none ends the run
 * of failures (the alert recovers).
 */
function dayEndFailedInARow(scrapes: readonly Scrape[]): number {
  const grown = (before: Scrape, now: Scrape, read: (scrape: Scrape) => number): number =>
    Math.max(0, read(now) - read(before));
  let run = 0;
  for (let index = 1; index < scrapes.length; index += 1) {
    const before = scrapes[index - 1];
    const now = scrapes[index];
    if (before === undefined || now === undefined) continue;
    const raised = grown(before, now, (scrape) => dayEndChecks(scrape, 'FAILED'));
    const checked = grown(before, now, (scrape) => dayEndChecks(scrape, 'CHECKED'));
    const left = grown(before, now, (scrape) =>
      total(scrape, 'delivery_day_end_run_failures_total'),
    );
    run = checked > 0 && left === 0 ? 0 : run + raised + (left > 0 ? checked : 0);
  }
  return run;
}

/** Section 3.2a: below 20 attempts in its window a provider percentage is not evidence either way. */
const PROVIDER_MINIMUM_ATTEMPTS = 20;

function providerRules(channel: 'EMAIL' | 'SMS'): AlertRule[] {
  const name = channel === 'EMAIL' ? 'email' : 'SMS';
  return [
    {
      id: `provider_down_${channel.toLowerCase()}_failure_rate`,
      alert: 'Provider down',
      severity: 'SEV-3',
      summary: `The ${name} provider has failed more than 5% of at least 20 credential messages for 15 minutes.`,
      runbook: '§4.1',
      fires: (history) =>
        anyInstance(history, (scrapes) => {
          const attempts = increase(scrapes, attemptsOf(channel), 15 * MINUTE);
          const failures = increase(scrapes, failuresOf(channel), 15 * MINUTE);
          return attempts >= PROVIDER_MINIMUM_ATTEMPTS && failures / attempts > 0.05;
        }),
    },
    {
      id: `provider_down_${channel.toLowerCase()}_success_rate`,
      alert: 'Provider down',
      severity: 'SEV-2',
      summary: `The ${name} provider accepted fewer than 80% of at least 20 credential messages in 10 minutes.`,
      runbook: '§4.1',
      fires: (history) =>
        anyInstance(history, (scrapes) => {
          const attempts = increase(scrapes, attemptsOf(channel), 10 * MINUTE);
          const successes = increase(scrapes, successesOf(channel), 10 * MINUTE);
          return attempts >= PROVIDER_MINIMUM_ATTEMPTS && successes / attempts < 0.8;
        }),
    },
    {
      id: `provider_down_${channel.toLowerCase()}_consecutive_failures`,
      alert: 'Provider down',
      severity: 'SEV-2',
      summary: `The ${name} provider has failed five credential messages in a row.`,
      runbook: '§4.1',
      fires: (history) =>
        anyInstance(history, (scrapes) => failuresSinceSuccess(scrapes, channel) >= 5),
    },
  ];
}

/** The three parts of the day-end lane (`delivery_day_end_parts_total{part}`). */
const DAY_END_PARTS = ['NOTICES', 'DRAFTS', 'CLOCK'] as const;

/** The hubs the failure backstop could not judge at its latest check: a gauge the worker serves once a check has run to its end. */
const BACKSTOP_UNUSABLE = 'pickup_backstop_unusable_hubs';

/** The sessions that outlived their person's standing or bundle (D-09-23): gauges the worker serves at every read, zero in a working platform. */
const OUTLIVING_STANDING = 'identity_sessions_outliving_standing';
const OUTLIVING_BUNDLE = 'identity_sessions_outliving_bundle';
/** Whether the latest reading of any instance shows the gauge above zero: a session found once is a person who must not be working and can, so no window is waited for. */
const aboveZeroAtTheLatestReading = (history: readonly Scrape[], name: string): boolean =>
  anyInstance(history, (scrapes) => {
    const last = scrapes.at(-1);
    return last !== undefined && total(last, name) > 0;
  });

const TRUST_AGE = 'attestation_trust_data_age_seconds';
/** The oldest verifier instance's age of its trust data, at each instance's latest reading. */
function oldestTrustAge(history: readonly Scrape[]): number | undefined {
  const ages = [...byInstance(history).values()]
    .map((scrapes) => scrapes.at(-1))
    .filter((scrape): scrape is Scrape => scrape?.samples.has(TRUST_AGE) === true)
    .map((scrape) => total(scrape, TRUST_AGE));
  return ages.length === 0 ? undefined : Math.max(...ages);
}

export const ALERT_RULES: readonly AlertRule[] = Object.freeze([
  {
    id: 'credential_delivery_backlog_warning',
    alert: 'Credential delivery',
    severity: 'SEV-3',
    summary: 'A credential message has been due for more than 2 minutes, for 15 minutes.',
    runbook: '§4.1',
    fires: (history) =>
      anyInstance(history, (scrapes) =>
        sustained(scrapes, (scrape) => hasAge(scrape) && age(scrape) > 2 * 60, 15 * MINUTE),
      ),
  },
  {
    id: 'credential_delivery_backlog_blocking',
    alert: 'Credential delivery',
    severity: 'SEV-2',
    summary:
      'A credential message has been due for more than 10 minutes: a principal is waiting for a link.',
    runbook: '§4.1',
    fires: (history) =>
      anyInstance(history, (scrapes) => {
        const last = scrapes.at(-1);
        return last !== undefined && hasAge(last) && age(last) > 10 * 60;
      }),
  },
  {
    id: 'credential_delivery_terminal_failure',
    alert: 'Credential delivery',
    severity: 'SEV-2',
    summary:
      'A credential message failed terminally: a security-sensitive dead letter, until triaged.',
    runbook: '§4.1',
    fires: (history) =>
      anyInstance(
        history,
        (scrapes) =>
          increase(
            scrapes,
            (scrape) => total(scrape, 'credential_delivery_jobs_failed_total'),
            15 * MINUTE,
          ) > 0,
      ),
  },
  {
    id: 'credential_delivery_lease_expired',
    alert: 'Credential delivery',
    // OBSERVABILITY_AND_RECOVERY.md names no severity for this condition of the row; SEV-3 ("a developing degradation") is this
    // task's reading, recorded for the Product Owner (plan section 7).
    severity: 'SEV-3',
    summary: 'A credential message lease expired with no outcome: a worker crashed or is too slow.',
    runbook: '§4.1',
    fires: (history) =>
      anyInstance(
        history,
        (scrapes) =>
          increase(
            scrapes,
            (scrape) => total(scrape, 'credential_delivery_leases_expired_total'),
            15 * MINUTE,
          ) > 0,
      ),
  },
  {
    id: 'text_messages_backlog_warning',
    alert: 'Text messages',
    severity: 'SEV-3',
    summary:
      'A business text or an outbox envelope has been due for more than 5 minutes, for 15 minutes.',
    runbook: '§4.1',
    fires: (history) =>
      anyInstance(history, (scrapes) =>
        sustained(scrapes, (scrape) => hasTextAge(scrape) && textAge(scrape) > 5 * 60, 15 * MINUTE),
      ),
  },
  {
    id: 'text_messages_scope_mismatch',
    alert: 'Text messages',
    severity: 'SEV-2',
    summary:
      'An outbox envelope and its aggregate disagree about scope: a security signal, and nothing was sent for it.',
    runbook: '§4.1',
    fires: (history) =>
      anyInstance(
        history,
        (scrapes) =>
          increase(
            scrapes,
            (scrape) => total(scrape, 'notification_relay_total', { outcome: 'SCOPE_MISMATCH' }),
            15 * MINUTE,
          ) > 0,
      ),
  },
  {
    id: 'text_messages_dead_letter',
    alert: 'Text messages',
    severity: 'SEV-3',
    summary:
      'An outbox envelope went to the dead letter, for an event no message answers or after the relay gave up: an act whose messages were never made.',
    runbook: '§4.1',
    fires: (history) =>
      anyInstance(history, (scrapes) => increase(scrapes, deadLettered, 15 * MINUTE) > 0),
  },
  {
    id: 'text_messages_provider_failure_rate',
    alert: 'Text messages',
    severity: 'SEV-3',
    summary:
      'The text provider refused, gave no answer or gave up on more than 10% of at least 20 business texts in 15 minutes.',
    runbook: '§4.1',
    fires: (history) =>
      anyInstance(history, (scrapes) => {
        const attempted = increase(scrapes, textAttempts, 15 * MINUTE);
        const failed = increase(scrapes, textFailures, 15 * MINUTE);
        return attempted >= PROVIDER_MINIMUM_ATTEMPTS && failed / attempted > 0.1;
      }),
  },
  ...providerRules('EMAIL'),
  ...providerRules('SMS'),
  {
    id: 'failure_backstop_threshold_unusable',
    alert: 'Failure backstop',
    // OBSERVABILITY_AND_RECOVERY.md names no severity for this condition: SEV-3 ("a developing degradation", the Ops decision queue is still worked by people) is this task's reading, recorded
    // for the Product Owner (plan section 7).
    severity: 'SEV-3',
    summary:
      'A hub has a pickup failure waiting and its stale_failure_backstop_hours is missing or unusable: the backstop does not escalate it.',
    runbook: '§4.3',
    fires: (history) =>
      anyInstance(history, (scrapes) => {
        const last = scrapes.at(-1);
        return (
          last !== undefined &&
          last.samples.has(BACKSTOP_UNUSABLE) &&
          total(last, BACKSTOP_UNUSABLE) > 0
        );
      }),
  },
  {
    id: 'failure_backstop_not_checking',
    alert: 'Failure backstop',
    severity: 'SEV-3',
    summary:
      'The failure backstop has failed to complete a check for 30 minutes: pickup failures left undecided are not being escalated.',
    runbook: '§4.3',
    fires: (history) =>
      anyInstance(history, (scrapes) => {
        const runs = (outcome: string) => (scrape: Scrape) =>
          total(scrape, 'pickup_backstop_runs_total', { outcome });
        return (
          increase(scrapes, runs('FAILED'), 30 * MINUTE) > 0 &&
          increase(scrapes, runs('CHECKED'), 30 * MINUTE) === 0
        );
      }),
  },
  {
    id: 'failure_backstop_job_late',
    alert: 'Failure backstop',
    // "Scheduled jobs" of OBSERVABILITY_AND_RECOVERY.md section 3.2: a critical scheduled job more than 15 minutes late with no documented reason is SEV-2. The backstop is critical (a failed pickup left undecided is
    // never escalated) and runs at the worker's start and every 15 minutes (`PICKUP_BACKSTOP_INTERVAL_MINUTES`), so a worker that is alive (it serves its gauge) and has completed no run of either outcome for 30
    // minutes, the interval and the 15 minutes of lateness, has a job that is late. `failure_backstop_not_checking` is the narrower case, a lane that fails while it looks.
    severity: 'SEV-2',
    summary:
      'The failure backstop, a critical scheduled job, has completed no run for 30 minutes (it runs every 15): pickup failures left undecided are not being checked.',
    runbook: '§4.3',
    fires: (history) =>
      anyInstance(history, (scrapes) => {
        const last = scrapes.at(-1);
        const first = scrapes[0];
        if (last === undefined || first === undefined || !hasAge(last)) return false;
        if (first.at > last.at - 30 * MINUTE) return false;
        const runs = (scrape: Scrape) => total(scrape, 'pickup_backstop_runs_total');
        return increase(scrapes, runs, 30 * MINUTE) === 0;
      }),
  },
  {
    id: 'delivery_day_end_hub_unjudged',
    alert: 'Delivery day end',
    severity: 'SEV-3',
    summary:
      'A hub cannot be judged by the day-end lane: a draft run waits and its delivery_operating_day_end is missing or unusable, or it holds parcels and a hold setting is missing or unusable.',
    runbook: '§4.3',
    fires: (history) =>
      anyInstance(history, (scrapes) => {
        const last = scrapes.at(-1);
        return (
          last !== undefined &&
          last.samples.has(DAY_END_UNJUDGED) &&
          total(last, DAY_END_UNJUDGED) > 0
        );
      }),
  },
  {
    id: 'delivery_day_end_checks_missed',
    alert: 'Delivery day end',
    severity: 'SEV-2',
    summary:
      'The day-end lane has missed two checks (none completed or failed for 30 minutes): drafts of an ended day are not being expired or rolled forward.',
    runbook: '§4.3',
    fires: (history) => anyInstance(history, dayEndMissed),
  },
  {
    id: 'delivery_day_end_checks_failing',
    alert: 'Delivery day end',
    severity: 'SEV-2',
    summary:
      'The day-end lane has failed three checks in a row: drafts of an ended day are not being expired or rolled forward.',
    runbook: '§4.3',
    // One outage is told once: a lane that also stopped looking is told as missed.
    fires: (history) =>
      anyInstance(history, (scrapes) => !dayEndMissed(scrapes) && dayEndFailedInARow(scrapes) >= 3),
  },
  {
    id: 'hub_handover_refused',
    alert: 'Pickup and hub',
    severity: 'SEV-3',
    summary:
      "A rider's hub handover was refused in the last 15 minutes: the custody of a run may not have reached the hub.",
    runbook: '§4.3c',
    fires: (history) =>
      anyInstance(
        history,
        (scrapes) =>
          increase(scrapes, (scrape) => total(scrape, 'hub_handover_refusals_total'), 15 * MINUTE) >
          0,
      ),
  },
  {
    id: 'evidence_uploads_refused',
    alert: 'Pickup and hub',
    severity: 'SEV-3',
    summary:
      'Three or more stored evidence objects were refused in 15 minutes (not the declared size, checksum, type or kind of file): a handset or the store is sending what was not declared.',
    runbook: '§4.3d',
    fires: (history) =>
      anyInstance(
        history,
        (scrapes) =>
          increase(
            scrapes,
            (scrape) => total(scrape, 'evidence_uploads_refused_total'),
            15 * MINUTE,
          ) >= 3,
      ),
  },
  {
    id: 'evidence_uploads_expired',
    alert: 'Pickup and hub',
    severity: 'SEV-3',
    summary:
      "Ten or more evidence captures were abandoned and expired in an hour: riders' uploads are not completing.",
    runbook: '§4.3d',
    fires: (history) =>
      anyInstance(
        history,
        (scrapes) =>
          increase(scrapes, (scrape) => total(scrape, 'evidence_uploads_expired_total'), HOUR) >=
          10,
      ),
  },
  {
    id: 'evidence_scanner_not_configured',
    alert: 'Evidence scanner',
    // OBSERVABILITY_AND_RECOVERY.md names no severity for the scanner's row: SEV-2 (a blocked flow) is this task's reading, recorded for the Product Owner: while no scanner is configured nothing
    // can be stored, so a rider cannot count a stop with its photos and Ops lets the count through without them, one stop at a time.
    severity: 'SEV-2',
    summary:
      'A rider tried to complete evidence and no content scanner is configured: nothing can be stored until one is.',
    runbook: '§4.3b',
    fires: (history) =>
      anyInstance(
        history,
        (scrapes) =>
          increase(
            scrapes,
            (scrape) => total(scrape, 'evidence_scans_total', { outcome: 'NOT_CONFIGURED' }),
            15 * MINUTE,
          ) > 0,
      ),
  },
  {
    id: 'evidence_scanner_unavailable',
    alert: 'Evidence scanner',
    severity: 'SEV-2',
    summary:
      'The content scanner has not answered for 15 minutes and has scanned nothing clean in that time: evidence is not being stored, and riders are told to try again.',
    runbook: '§4.3b',
    fires: (history) =>
      anyInstance(history, (scrapes) => {
        const scans = (outcome: string) => (scrape: Scrape) =>
          total(scrape, 'evidence_scans_total', { outcome });
        return (
          increase(scrapes, scans('UNAVAILABLE'), 15 * MINUTE) > 0 &&
          increase(scrapes, scans('CLEAN'), 15 * MINUTE) === 0
        );
      }),
  },
  {
    id: 'evidence_scan_flagged',
    alert: 'Evidence scanner',
    // Run B, D-B3 (the Product Owner, 13 November 2026): any flagged scan. SEV-2 is this task's reading, recorded for the Product Owner, as the scanner's other rules are: a rider's handset sent a
    // file the scanner flagged, which is a security fact for a person to look at (the platform refused the file, removed its object and wrote the event `pickup.evidence.flagged`), not an outage.
    severity: 'SEV-2',
    summary:
      'The content scanner flagged an uploaded file: the platform refused it and removed its object, and wrote the enhanced event pickup.evidence.flagged. Look at whose handset sent it.',
    runbook: '§4.3b',
    fires: (history) =>
      anyInstance(
        history,
        (scrapes) =>
          increase(
            scrapes,
            (scrape) => total(scrape, 'evidence_scans_total', { outcome: 'FLAGGED' }),
            15 * MINUTE,
          ) > 0,
      ),
  },
  {
    id: 'evidence_flagged_object_not_removed',
    alert: 'Evidence scanner',
    severity: 'SEV-2',
    summary:
      'The platform could not remove an object the scanner flagged: it may still be in the bucket. The upload was refused all the same; remove the object or let the lifecycle rule take it.',
    runbook: '§4.3b',
    fires: (history) =>
      anyInstance(
        history,
        (scrapes) =>
          increase(
            scrapes,
            (scrape) => total(scrape, 'evidence_object_removals_total', { outcome: 'FAILED' }),
            15 * MINUTE,
          ) > 0,
      ),
  },
  {
    id: 'vendor_decisions_conflicting',
    alert: 'Vendor administration',
    // OBSERVABILITY_AND_RECOVERY.md section 3.2 states the figure, five or more in 15 minutes. Two officers who act at once make one such refusal and nothing more (the record is decided once, and the other is told); a
    // rate of them is what says a screen is showing an old record. SEV-3 and the figure were approved by the Product Owner on 6 December 2026 as launch defaults, to be tuned from real traffic (D-08-04).
    severity: 'SEV-3',
    summary:
      'Five or more decisions on vendor records were refused in 15 minutes because the record had changed since it was read: a screen may be showing an old record.',
    runbook: '§4.3e',
    // The four rules of this row judge the whole service (D-08-15 (3), the Product Owner's ruling of 6 December 2026, as the stale-decision rule of the identity row does): what every API process counted, added,
    // and an instance that has said nothing for the window counted nothing in it.
    fires: (history) =>
      serviceIncrease(
        history,
        (scrape) => total(scrape, 'vendor_decision_conflicts_total'),
        15 * MINUTE,
      ) >= 5,
  },
  {
    id: 'vendor_suspension_held_nothing',
    alert: 'Vendor administration',
    // A suspension that holds nothing is ordinary for a vendor with no order in flight, so this is a look and not a repair; SEV-3 was approved by the Product Owner on 6 December 2026 as a launch default (D-08-04).
    severity: 'SEV-3',
    summary:
      'A vendor was suspended and no item was held: if the vendor has an order in flight, nothing protects it, and a person is to look.',
    runbook: '§4.3e',
    fires: (history) =>
      serviceIncrease(
        history,
        (scrape) => total(scrape, 'vendor_suspensions_total', { result: 'HELD_NOTHING' }),
        15 * MINUTE,
      ) > 0,
  },
  {
    id: 'vendor_escalation_refused_for_notice',
    alert: 'Vendor administration',
    // The escalation is a Platform Admin's act and the refusal is told to them at once; the alert is for the item that stays held with nobody told. SEV-3 was approved by the Product Owner on 6 December 2026 as a
    // launch default (D-08-04).
    severity: 'SEV-3',
    summary:
      'An escalation of a held parcel was refused because a notice the rule requires could not be recorded: the item stays held and nobody was told.',
    runbook: '§4.3e',
    fires: (history) =>
      serviceIncrease(
        history,
        (scrape) => total(scrape, 'vendor_escalations_refused_total'),
        15 * MINUTE,
      ) > 0,
  },
  {
    id: 'vendor_notice_email_not_delivered',
    alert: 'Vendor administration',
    // An email is held back as CHANNEL_NOT_AVAILABLE where the worker sends real texts and has no email provider (Resend): a deployment where email is not set up. Today the only email is the notice of an
    // escalation to a vendor that registered no phone, which 29.6 says the vendor is always sent. The rule, its words and SEV-3 were approved by the Product Owner on 6 December 2026 (D-08-04).
    severity: 'SEV-3',
    summary:
      'An email was recorded and not delivered because email is not set up here: today, the notice of an escalation to a vendor that registered no phone. Tell the vendor by phone.',
    runbook: '§4.3e',
    fires: (history) =>
      serviceIncrease(
        history,
        (scrape) =>
          total(scrape, 'notification_suppressed_total', { reason: 'CHANNEL_NOT_AVAILABLE' }),
        15 * MINUTE,
      ) > 0,
  },
  {
    id: 'identity_decisions_conflicting',
    alert: 'Identity administration',
    // OBSERVABILITY_AND_RECOVERY.md section 3.2 states the figure, five or more in 15 minutes, as it does for the vendors' acts. Two officers who act at once make one such refusal and nothing more (the record is decided once,
    // and the other is told); a rate of them is what says a screen is showing an old record. SEV-3 and the figure are this task's reading (S9.33), confirmed by the Product Owner on 6 December 2026.
    severity: 'SEV-3',
    summary:
      'Five or more decisions on riders, staff members or bundle changes were refused in 15 minutes because the record had changed since it was read: a screen may be showing an old record.',
    runbook: '§4.3f',
    // The figure is the service's (the review of 6 December 2026, finding 7): the refusals every API process counted, added, and not the most one process counted.
    fires: (history) =>
      serviceIncrease(
        history,
        (scrape) => total(scrape, 'identity_decision_conflicts_total'),
        15 * MINUTE,
      ) >= 5,
  },
  {
    id: 'staff_offboarding_refused_for_successors',
    alert: 'Identity administration',
    // The retirement of a bootstrap administrator is a Platform Admin's act and the refusal is told to them at once; the alert is for the administrator who stays active because the two successors are not there yet, which is
    // the condition the platform keeps on purpose. SEV-3 is this task's reading (S9.33), confirmed by the Product Owner on 6 December 2026.
    severity: 'SEV-3',
    summary:
      'The offboarding of a bootstrap administrator was refused for want of two qualifying successors: the administrator stays active and nothing was changed.',
    runbook: '§4.3f',
    fires: (history) =>
      anyInstance(
        history,
        (scrapes) =>
          increase(
            scrapes,
            (scrape) => total(scrape, 'staff_offboarding_refused_total'),
            15 * MINUTE,
          ) > 0,
      ),
  },
  {
    id: 'identity_access_removal_failed',
    alert: 'Identity administration',
    // An act that exists to end someone's access failed and **is known to have rolled back**: a person who must lose access keeps it until the officer repeats the act, and nothing else tells anyone. That is a person who
    // should not be working and is, so it is SEV-2 (a security fact that waits for a person), and not the SEV-3 of the two rules above. The severity and the window are this task's reading (S9.33), confirmed by the Product Owner on 6 December 2026.
    // **What it claims is only what is known** (the review of 6 December 2026, finding 7): a failure whose commit was in flight is the next rule's, which does not say the person kept the access.
    severity: 'SEV-2',
    summary:
      'An act that ends a person’s access (a suspension, an offboarding, a rider made unavailable, the approval of a bundle change) failed and is known to have rolled back: the person still has the access it was to end, until the act is made again and succeeds.',
    runbook: '§4.3f',
    fires: (history) =>
      anyInstance(
        history,
        (scrapes) =>
          increase(
            scrapes,
            (scrape) =>
              total(scrape, 'identity_access_removals_failed_total', { outcome: 'ROLLED_BACK' }),
            15 * MINUTE,
          ) > 0,
      ),
  },
  {
    id: 'identity_access_removal_outcome_unknown',
    alert: 'Identity administration',
    // The commit of an act that ends access was in flight when the connection ended or the request's budget ran out: **it may have committed**, so the person may already have lost the access, and an officer who repeats the act
    // blind meets a conflict, or ends a session twice. Nothing is claimed of the person's access; the person on call reads the person's standing and sessions (section 4.3f) and repeats the act only if the access is still there.
    // SEV-2 for the same reason as the rule above: until it is read, a person who must not be working may be. The severity and the window are the same reading (S9.33, finding 7), confirmed by the Product Owner on 6 December 2026.
    severity: 'SEV-2',
    summary:
      'An act that ends a person’s access (a suspension, an offboarding, a rider made unavailable, the approval of a bundle change) did not say whether it committed: the person may or may not have lost the access. Read the person’s standing and sessions before the act is repeated.',
    runbook: '§4.3f',
    fires: (history) =>
      anyInstance(
        history,
        (scrapes) =>
          increase(
            scrapes,
            (scrape) =>
              total(scrape, 'identity_access_removals_failed_total', { outcome: 'UNKNOWN' }),
            15 * MINUTE,
          ) > 0,
      ),
  },
  {
    id: 'identity_session_outlives_standing',
    alert: 'Identity administration',
    // D-09-23, the production detector (the Product Owner's decisions of 6 and 7 December 2026: SEV-2 at any value above zero). Every act that ends someone's access ends all their unended sessions, so the figure is zero unless a
    // session outlived its person, whichever act or path left it: a person who must not be working and can, which is the security fact of the two rules above, and is read at the first reading with no window.
    severity: 'SEV-2',
    summary:
      'A session that nothing ended belongs to a person who is no longer active (a suspended or offboarded staff member, a rider who is not active, a suspended vendor account): end the person’s sessions, then find the act that left them.',
    runbook: '§4.3f',
    fires: (history) => aboveZeroAtTheLatestReading(history, OUTLIVING_STANDING),
  },
  {
    id: 'identity_session_outlives_bundle',
    alert: 'Identity administration',
    // D-09-23, as the rule above: the approval of a bundle change ends every session of the person, so a staff session under a bundle the person no longer holds carries authority they no longer have.
    severity: 'SEV-2',
    summary:
      'A staff session that nothing ended was issued from a bundle the person no longer holds: it carries the authority of the old role. End the person’s sessions, then find the act that left them.',
    runbook: '§4.3f',
    fires: (history) => aboveZeroAtTheLatestReading(history, OUTLIVING_BUNDLE),
  },
  // ---- The delivery day: loads, notices and the lane's parts (SLICE-002, Batch 12, Part E; OBSERVABILITY_AND_RECOVERY.md section 3 and section 4.3g). **Every figure and every severity of these rules is PROVISIONAL**: a launch
  // default of the task's reading, marked `provisional`, which the Product Owner confirms or sets and telemetry recalibrates, and which may not be recalibrated in a direction that relaxes a Product target. They judge the
  // whole service (what every process counted, added), as the vendor and identity rules do. None reads a label that could identify anyone: there is none.
  {
    id: 'delivery_approvals_refused_repeatedly',
    alert: 'Delivery loads',
    // PROVISIONAL (five in 15 minutes, SEV-3). A refused approval is the database's own judgement working, as a stale decision is: one is an officer meeting a blocker, and a rate of them is a plan or a screen that keeps meeting the
    // same one. The checks are `delivery_run_approval_refusals_total{check}` and the officer's refusal; the figure is the one the vendor and identity rules were given for their stale decisions.
    severity: 'SEV-3',
    provisional: true,
    summary:
      'Five or more approvals of a delivery load were refused in 15 minutes: a plan or a screen keeps meeting a blocker. Read which check (the refusal lists every blocker) before anything is approved again.',
    runbook: '§4.3g',
    fires: (history) =>
      serviceIncrease(
        history,
        (scrape) => total(scrape, 'delivery_run_approvals_total', { result: 'REFUSED' }),
        15 * MINUTE,
      ) >= 5,
  },
  {
    id: 'delivery_receipt_refused',
    alert: 'Delivery loads',
    // PROVISIONAL (any in 15 minutes, SEV-3). A receipt that finds its approval no longer true **ends the approval** (committed): a rider stands with a load that is not approved until an officer approves it again. SEV-3 is this task's
    // reading; the owner may rate a rider waiting at the hub higher.
    severity: 'SEV-3',
    provisional: true,
    summary:
      'A receipt of a delivery load was refused because the approval was no longer true: the approval is ended and the rider holds a load that nobody has approved. Approve it again once its blockers are read.',
    runbook: '§4.3g',
    fires: (history) =>
      serviceIncrease(
        history,
        (scrape) => total(scrape, 'delivery_run_receipts_total', { result: 'REFUSED' }),
        15 * MINUTE,
      ) > 0,
  },
  {
    id: 'delivery_assisted_receipts_repeated',
    alert: 'Delivery loads',
    // PROVISIONAL (three in an hour, SEV-3). An assisted receipt is the exception for a connectivity loss or a temporary technical problem of the rider's app; a rate of them is the app not reaching the API.
    severity: 'SEV-3',
    provisional: true,
    summary:
      'Three or more receipts of a delivery load were recorded by an officer on the rider’s word in an hour: the riders’ app may not be reaching the API.',
    runbook: '§4.3g',
    fires: (history) =>
      serviceIncrease(
        history,
        (scrape) => total(scrape, 'delivery_run_assisted_receipts_total'),
        HOUR,
      ) >= 3,
  },
  {
    id: 'delivery_load_discrepancy_reported',
    alert: 'Delivery loads',
    // PROVISIONAL (any in 15 minutes, SEV-3). A report against the load (a parcel missing, unexpected or damaged) bars the approval, or the start, until an officer resolves it: unreconciled work that a person must pick up. It is
    // an event (a report was made), not the age of one that stayed open, which is a state the runbook reads from the run and not a series (section 4.3g, step 4).
    severity: 'SEV-3',
    provisional: true,
    summary:
      'A rider reported a difference in a delivery load (a parcel missing, unexpected or damaged): the approval or the start is barred until an officer resolves it.',
    runbook: '§4.3g',
    fires: (history) =>
      serviceIncrease(
        history,
        (scrape) => total(scrape, 'delivery_load_discrepancies_reported_total'),
        15 * MINUTE,
      ) > 0,
  },
  {
    id: 'delivery_recall_opened',
    alert: 'Delivery loads',
    // PROVISIONAL (any in 15 minutes, SEV-3). A received load recalled before the start is rare and is the answer to a dispute after the receipt: it freezes the load until every parcel is verified back or held.
    severity: 'SEV-3',
    provisional: true,
    summary:
      'A received delivery load was recalled: its parcels are frozen until each is verified back or held by Senior Ops.',
    runbook: '§4.3g',
    fires: (history) =>
      serviceIncrease(
        history,
        (scrape) => total(scrape, 'delivery_run_recalls_total', { event: 'OPENED' }),
        15 * MINUTE,
      ) > 0,
  },
  {
    id: 'delivery_recall_parcel_unrecovered',
    alert: 'Delivery loads',
    // PROVISIONAL (any in 15 minutes, SEV-2). A recall that records the gap for Senior Ops, or holds a parcel as not recovered, leaves a parcel accountable and not found: custody and money, which is a person's to follow, so SEV-2 is
    // this task's reading. The parcel stays held and accountable; no step releases it (section 4.3g).
    severity: 'SEV-2',
    provisional: true,
    summary:
      'A recall of a delivery load recorded a gap for Senior Ops or held a parcel as not recovered: the parcel stays held and accountable until it is found.',
    runbook: '§4.3g',
    fires: (history) =>
      serviceIncrease(
        history,
        (scrape) =>
          total(scrape, 'delivery_run_recalls_total', { event: 'ESCALATED' }) +
          total(scrape, 'delivery_run_recalls_total', { event: 'HELD_AS_NOT_RECOVERED' }),
        15 * MINUTE,
      ) > 0,
  },
  {
    id: 'delivery_notices_failed_repeatedly',
    alert: 'Delivery notices',
    // PROVISIONAL (three in 15 minutes, SEV-3). Volume-free, as the provider's five consecutive failures are: a notice of the delivery day (a reminder, a held parcel's, the recipient's morning text) that the provider refused or whose
    // schedule ended. The percentage rule of the text provider needs twenty attempts, which a hub's notices rarely make.
    severity: 'SEV-3',
    provisional: true,
    summary:
      'Three or more notices of the delivery day (a reminder, a held parcel’s notice, a recipient’s text) failed in 15 minutes: the provider refused them or the schedule ended. Tell the people by phone.',
    runbook: '§4.3g',
    fires: (history) =>
      serviceIncrease(
        history,
        (scrape) => total(scrape, 'delivery_notices_total', { stage: 'FAILED' }),
        15 * MINUTE,
      ) >= 3,
  },
  {
    id: 'delivery_morning_text_failed',
    alert: 'Delivery notices',
    // PROVISIONAL (any in 15 minutes, SEV-3). The delivery-morning text is mandatory and the only routine text before delivery: a recipient it failed to reach is told by the officer.
    severity: 'SEV-3',
    provisional: true,
    summary:
      'A recipient’s delivery-morning text failed (the provider refused it, or the schedule ended): the recipient was not told, and the officer calls.',
    runbook: '§4.3g',
    fires: (history) =>
      serviceIncrease(
        history,
        (scrape) =>
          total(scrape, 'delivery_notices_total', { notice: 'MORNING_TEXT', stage: 'FAILED' }),
        15 * MINUTE,
      ) > 0,
  },
  {
    id: 'delivery_morning_text_withheld_for_amount',
    alert: 'Delivery notices',
    // PROVISIONAL (any in 15 minutes, SEV-3). A morning text is withheld, and nothing is sent, when the amount it would state cannot be resolved (a payer correction or a change of terms is waiting): no amount is guessed, and an
    // officer decides the change.
    severity: 'SEV-3',
    provisional: true,
    summary:
      'A recipient’s delivery-morning text was withheld because the amount it would state cannot be resolved: a payer correction or a change of terms is waiting for a decision, and nothing was sent.',
    runbook: '§4.3g',
    fires: (history) =>
      serviceIncrease(
        history,
        (scrape) =>
          total(scrape, 'delivery_notices_withheld_total', {
            notice: 'MORNING_TEXT',
            reason: 'AMOUNT_UNRESOLVED',
          }),
        15 * MINUTE,
      ) > 0,
  },
  {
    id: 'delivery_notice_outcome_uncertain',
    alert: 'Delivery notices',
    // PROVISIONAL (any in 15 minutes, SEV-3). A message that is never sent twice (the recipient's texts) whose answer was lost ends as uncertain and is **not sent again**: it may have left. The officer reads the message log, and the
    // recipient is told by phone only if the log says it did not arrive. The existing counter is read, which counts every such message.
    severity: 'SEV-3',
    provisional: true,
    summary:
      'A text that is never sent twice has an unknown outcome: the provider’s answer was lost, so it may have been sent. It is not sent again; read the message log before anyone is told.',
    runbook: '§4.3g',
    fires: (history) =>
      serviceIncrease(
        history,
        (scrape) => total(scrape, 'notification_sends_total', { result: 'UNCERTAIN' }),
        15 * MINUTE,
      ) > 0,
  },
  {
    id: 'delivery_recipient_texts_hub_unjudged',
    alert: 'Delivery notices',
    // PROVISIONAL (any hub at the latest reading, SEV-3). A hub with no morning time, or with a time, a switch or a zone value that is not usable, sends no morning text (no time of day is invented): the mandatory text to its recipients
    // is not sent. A zone with no heads-up value is **not** this alert: unset is the normal state until the owner sets one, and the series is for the eye (`ZONE_NOT_SET`).
    severity: 'SEV-3',
    provisional: true,
    summary:
      'A hub sends no delivery-morning text because it has set no morning time, or a time, a switch or a zone value that is not usable: its recipients are not told. Set the value (the worker’s log names the hub).',
    runbook: '§4.3g',
    fires: (history) =>
      anyInstance(history, (scrapes) => {
        const last = scrapes.at(-1);
        return (
          last !== undefined &&
          total(last, 'delivery_recipient_texts_unjudged', { cause: 'HUB_NOT_SET' }) +
            total(last, 'delivery_recipient_texts_unjudged', { cause: 'HUB_UNUSABLE' }) >
            0
        );
      }),
  },
  {
    id: 'delivery_day_end_part_stalled',
    alert: 'Delivery day end',
    // PROVISIONAL (30 minutes, SEV-3). The lane takes three parts in turn (the recipient's texts, the drafts, the holding clock); a part that completed no run in 30 minutes while it was **starved of time or raised** is a part that is
    // not working though the lane checks: the whole check (`delivery_day_end_runs_total`) cannot say which. A part whose place another worker holds (`BUSY`) is not this, and a lane that stopped altogether is
    // `delivery_day_end_checks_missed`, told once.
    severity: 'SEV-3',
    provisional: true,
    summary:
      'A part of the day-end lane (the recipient’s texts, the drafts of an ended day, or the holding area’s clock) has completed no run in 30 minutes: it is starved of time or it fails, though the lane checks.',
    runbook: '§4.3g',
    fires: (history) =>
      anyInstance(history, (scrapes) => {
        const last = scrapes.at(-1);
        const first = scrapes[0];
        if (last === undefined || first === undefined || first.at > last.at - 30 * MINUTE) {
          return false;
        }
        if (dayEndMissed(scrapes)) return false;
        const runs = (part: string, outcomes: readonly string[]) => (scrape: Scrape) =>
          outcomes.reduce(
            (sum, outcome) =>
              sum + total(scrape, 'delivery_day_end_parts_total', { part, outcome }),
            0,
          );
        return DAY_END_PARTS.some(
          (part) =>
            increase(scrapes, runs(part, ['DONE']), 30 * MINUTE) === 0 &&
            increase(scrapes, runs(part, ['NO_TIME', 'FAILED']), 30 * MINUTE) > 0,
        );
      }),
  },
  {
    id: 'attestation_trust_data_aging_warning',
    alert: 'Attestation trust data aging',
    severity: 'SEV-3',
    summary: 'The oldest verifier instance holds a revocation list older than 12 hours.',
    runbook: '§4.3a',
    fires: (history) => {
      const oldest = oldestTrustAge(history);
      return oldest !== undefined && oldest > (12 * HOUR) / 1000;
    },
  },
  {
    id: 'attestation_trust_data_aging_critical',
    alert: 'Attestation trust data aging',
    severity: 'SEV-2',
    summary:
      'The oldest verifier instance holds a revocation list older than 24 hours, or could not load the accepted roots: new rider enrolment and replacement fail closed.',
    runbook: '§4.3a',
    fires: (history) => {
      const oldest = oldestTrustAge(history);
      const rootsFailed = anyInstance(
        history,
        (scrapes) =>
          increase(
            scrapes,
            (scrape) => total(scrape, 'attestation_trust_roots_load_failures_total'),
            15 * MINUTE,
          ) > 0,
      );
      return rootsFailed || (oldest !== undefined && oldest > (24 * HOUR) / 1000);
    },
  },
] satisfies AlertRule[]);

/** The rules that fire on a history of scrapes. */
export function firingAlerts(
  history: readonly Scrape[],
  rules: readonly AlertRule[] = ALERT_RULES,
): AlertRule[] {
  return rules.filter((rule) => rule.fires(history));
}
