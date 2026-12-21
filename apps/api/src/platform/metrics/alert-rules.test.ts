import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  IDENTITY_ACCESS_REMOVAL_ACTS,
  IDENTITY_DECISION_ACTS,
  SESSION_PRINCIPALS,
  SUCCESSOR_REFUSAL_RULES,
  type IdentityDecisionAct,
  type SessionPrincipal,
} from '../auth/identity-administration/identity-administration-vocabulary.js';
import {
  ESCALATION_NOTICE_RULES,
  VENDOR_DECISION_ACTS,
  type VendorDecisionAct,
} from '../auth/vendor/vendor-vocabulary.js';
import { SUPPRESSION_REASONS } from '../notifications/notification-vocabulary.js';
import { ALERT_RULES, firingAlerts, parseExposition, type Scrape } from './alert-rules.js';
import { BoundedMetrics } from './bounded.metrics.adapter.js';
import { renderExposition } from './exposition.js';
import { METRIC_DEFINITIONS } from './metric-catalogue.js';

const MINUTE = 60_000;

/** A scrape of one instance at `minutes`, with the given series. */
const scrape = (
  minutes: number,
  samples: Record<string, number>,
  instance = 'worker-1',
): Scrape => ({
  at: minutes * MINUTE,
  instance,
  samples: new Map(Object.entries(samples)),
});

const firing = (history: readonly Scrape[]): string[] =>
  firingAlerts(history)
    .map((rule) => rule.id)
    .toSorted();

const AGE = 'credential_delivery_oldest_due_age_seconds';
const attempts = (channel: string, result: string) =>
  `credential_delivery_attempts_total{channel="${channel}",result="${result}"}`;

describe('the alert rules of the business texts (S1.12e; the Product Owner’s thresholds of 30 October 2026)', () => {
  const TEXT_AGE = 'notification_oldest_due_age_seconds';
  const sends = (result: string) => `notification_sends_total{result="${result}"}`;
  const relay = (outcome: string) => `notification_relay_total{outcome="${outcome}"}`;
  /** Scrapes every five minutes up to `minutes`, the series growing linearly from `from` to `to`. */
  const growing = (minutes: number, series: Record<string, readonly [number, number]>): Scrape[] =>
    Array.from({ length: minutes / 5 + 1 }, (_, step) =>
      scrape(
        step * 5,
        Object.fromEntries(
          Object.entries(series).map(([name, [from, to]]) => [
            name,
            from + ((to - from) * step) / (minutes / 5),
          ]),
        ),
      ),
    );

  it('fire nothing on a quiet history', () => {
    expect(
      firing(
        growing(20, {
          [TEXT_AGE]: [0, 0],
          [sends('SENT')]: [10, 30],
          [relay('MATERIALISED')]: [5, 25],
        }),
      ),
    ).toEqual([]);
  });

  describe('the backlog of business texts', () => {
    // Break caught: a backlog alert that pages on one slow reading, or never pages on one that lasts.
    it('warns when work has been due for more than 5 minutes for 15 minutes, and not for less', () => {
      const old = Array.from({ length: 16 }, (_, minute) =>
        scrape(minute, { [TEXT_AGE]: 301 + minute * 60 }),
      );
      expect(firing(old)).toEqual(['text_messages_backlog_warning']);
      expect(firing(old.slice(0, 14))).toEqual([]);
      const brief = Array.from({ length: 16 }, (_, minute) =>
        scrape(minute, { [TEXT_AGE]: minute === 7 ? 0 : 400 }),
      );
      expect(firing(brief)).toEqual([]);
    });

    // Break caught: the boundary read as the other side, so that exactly five minutes pages.
    it('does not warn at exactly 5 minutes', () => {
      expect(
        firing(Array.from({ length: 16 }, (_, minute) => scrape(minute, { [TEXT_AGE]: 300 }))),
      ).toEqual([]);
    });

    // Break caught: a worker that predates the series read as one with a backlog of zero, or of everything.
    it('does not warn of a worker that serves no such gauge', () => {
      expect(
        firing(Array.from({ length: 16 }, (_, minute) => scrape(minute, { [AGE]: 0 }))),
      ).toEqual([]);
    });
  });

  describe('the dead letter', () => {
    // Break caught: an act whose messages were never made, going unnoticed because the message log cannot show it.
    it.each(['UNKNOWN_EVENT', 'SCHEDULE_EXHAUSTED'])(
      'raises a finding when an envelope goes to the dead letter as %s',
      (outcome) => {
        expect(
          firing([scrape(0, { [relay(outcome)]: 0 }), scrape(5, { [relay(outcome)]: 1 })]),
        ).toEqual(['text_messages_dead_letter']);
      },
    );

    // Break caught: the ordinary outcomes of a relay read as dead letters.
    it.each(['MATERIALISED', 'NOTHING_TO_SEND', 'RETRY'])(
      'does not for a relay that ends as %s',
      (outcome) => {
        expect(
          firing([scrape(0, { [relay(outcome)]: 0 }), scrape(5, { [relay(outcome)]: 40 })]),
        ).toEqual([]);
      },
    );

    // Break caught: a window shorter than a quarter of an hour, so that a dead letter ten minutes old is no longer a finding.
    it('is still a finding ten minutes later, within the quarter of an hour', () => {
      expect(
        firing([
          scrape(0, { [relay('UNKNOWN_EVENT')]: 0 }),
          scrape(10, { [relay('UNKNOWN_EVENT')]: 1 }),
          scrape(20, { [relay('UNKNOWN_EVENT')]: 1 }),
        ]),
      ).toEqual(['text_messages_dead_letter']);
    });

    it('does not for a dead letter that was already there, or one older than the window', () => {
      expect(
        firing([
          scrape(0, { [relay('UNKNOWN_EVENT')]: 2 }),
          scrape(5, { [relay('UNKNOWN_EVENT')]: 2 }),
        ]),
      ).toEqual([]);
      expect(
        firing([
          scrape(0, { [relay('UNKNOWN_EVENT')]: 0 }),
          scrape(5, { [relay('UNKNOWN_EVENT')]: 1 }),
          scrape(25, { [relay('UNKNOWN_EVENT')]: 1 }),
        ]),
      ).toEqual([]);
    });
  });

  describe('the scope mismatch', () => {
    // Break caught: the security signal of SECURITY_DESIGN.md §14.7 step 8 raised as an ordinary finding, or not at all.
    it('raises the security signal, as SEV-2, and not the dead-letter finding', () => {
      const history = [
        scrape(0, { [relay('SCOPE_MISMATCH')]: 0 }),
        scrape(5, { [relay('SCOPE_MISMATCH')]: 1 }),
      ];
      expect(firing(history)).toEqual(['text_messages_scope_mismatch']);
      expect(firingAlerts(history).map((rule) => rule.severity)).toEqual(['SEV-2']);
    });

    // Break caught: the same window shortened, so that a mismatch ten minutes old is no longer a signal.
    it('is still a signal ten minutes later, within the quarter of an hour', () => {
      expect(
        firing([
          scrape(0, { [relay('SCOPE_MISMATCH')]: 0 }),
          scrape(10, { [relay('SCOPE_MISMATCH')]: 1 }),
          scrape(20, { [relay('SCOPE_MISMATCH')]: 1 }),
        ]),
      ).toEqual(['text_messages_scope_mismatch']);
    });

    it('does not for the same count read again', () => {
      expect(
        firing([
          scrape(0, { [relay('SCOPE_MISMATCH')]: 3 }),
          scrape(5, { [relay('SCOPE_MISMATCH')]: 3 }),
        ]),
      ).toEqual([]);
    });

    // Break caught: the window lengthened, so that a mismatch from twenty minutes ago is still read as a new one.
    it('does not for a mismatch older than the quarter of an hour', () => {
      expect(
        firing([
          scrape(0, { [relay('SCOPE_MISMATCH')]: 0 }),
          scrape(5, { [relay('SCOPE_MISMATCH')]: 1 }),
          scrape(25, { [relay('SCOPE_MISMATCH')]: 1 }),
        ]),
      ).toEqual([]);
    });
  });

  describe('the provider’s refusals, silences and exhausted schedules (at least 20 texts, 15 minutes)', () => {
    // Break caught: a percentage read on too little traffic (section 3.2a), or the threshold read as at-or-above.
    it('flags more than 10% of at least 20 texts, and not 10% or fewer texts', () => {
      expect(
        firing(growing(15, { [sends('SENT')]: [0, 17], [sends('REJECTED')]: [0, 3] })),
      ).toEqual(['text_messages_provider_failure_rate']);
      expect(
        firing(growing(15, { [sends('SENT')]: [0, 18], [sends('REJECTED')]: [0, 2] })),
      ).toEqual([]);
      expect(
        firing(growing(15, { [sends('SENT')]: [0, 9], [sends('REJECTED')]: [0, 10] })),
      ).toEqual([]);
    });

    // Break caught: an unanswered attempt, the first sign of an outage, read as a success until its schedule ends hours later.
    it.each(['REJECTED', 'RETRY', 'SCHEDULE_EXHAUSTED'])('counts %s as a failure', (result) => {
      expect(firing(growing(15, { [sends('SENT')]: [0, 14], [sends(result)]: [0, 6] }))).toEqual([
        'text_messages_provider_failure_rate',
      ]);
    });

    // Break caught: a window shorter than a quarter of an hour, so that failures ten minutes old no longer count.
    it('still flags failures ten minutes old, within the quarter of an hour', () => {
      expect(
        firing([
          scrape(0, { [sends('SENT')]: 0, [sends('REJECTED')]: 0 }),
          scrape(10, { [sends('SENT')]: 14, [sends('REJECTED')]: 6 }),
          scrape(20, { [sends('SENT')]: 24, [sends('REJECTED')]: 6 }),
        ]),
      ).toEqual(['text_messages_provider_failure_rate']);
    });

    // Break caught: the failures of an hour ago paging now.
    it('judges the last 15 minutes and not the history', () => {
      const history = [
        scrape(0, { [sends('SENT')]: 0, [sends('REJECTED')]: 0 }),
        scrape(20, { [sends('SENT')]: 10, [sends('REJECTED')]: 30 }),
        scrape(30, { [sends('SENT')]: 40, [sends('REJECTED')]: 30 }),
        scrape(45, { [sends('SENT')]: 70, [sends('REJECTED')]: 30 }),
      ];
      expect(firing(history)).toEqual([]);
    });
  });
});

describe('the alert rules of the credential path and the trust data (S0.68)', () => {
  it('read what the exposition writes', () => {
    const metrics = new BoundedMetrics({
      policy: 'throw',
      clock: { monotonicMilliseconds: () => 0 },
    });
    metrics.increment('credential_delivery_attempts_total', {
      channel: 'EMAIL',
      result: 'REJECTED',
    });
    const samples = parseExposition(
      renderExposition(metrics.snapshot(), [{ name: AGE, value: 3 }]),
    );
    expect(samples.get(attempts('EMAIL', 'REJECTED'))).toBe(1);
    expect(samples.get(attempts('EMAIL', 'ACCEPTED'))).toBe(0);
    expect(samples.get(AGE)).toBe(3);
    expect(() => parseExposition('not a sample')).toThrow();
  });

  it('fire nothing on a quiet history', () => {
    expect(firing([scrape(0, { [AGE]: 0 }), scrape(20, { [AGE]: 0 })])).toEqual([]);
  });

  describe('the backlog of credential messages (Queue thresholds: a blocking queue)', () => {
    // Break caught: a backlog alert that pages on one slow reading, or never pages on one that lasts.
    it('warns when a message has been due for more than 2 minutes for 15 minutes, and not for less', () => {
      const old = Array.from({ length: 16 }, (_, minute) =>
        scrape(minute, { [AGE]: 121 + minute * 60 }),
      );
      expect(firing(old)).toContain('credential_delivery_backlog_warning');
      expect(firing(old.slice(2))).not.toContain('credential_delivery_backlog_warning');
      const broken = old.map((entry, index) => (index === 8 ? scrape(8, { [AGE]: 120 }) : entry));
      expect(firing(broken)).not.toContain('credential_delivery_backlog_warning');
    });

    it('is SEV-2 the moment a message has been due for more than 10 minutes', () => {
      expect(firing([scrape(0, { [AGE]: 601 })])).toContain('credential_delivery_backlog_blocking');
      expect(firing([scrape(0, { [AGE]: 600 })])).not.toContain(
        'credential_delivery_backlog_blocking',
      );
    });
  });

  describe('the dead letter and the expired lease (Credential delivery)', () => {
    it('fires on any terminal failure, and on any lease that expired with no outcome, and not on a counter that stood still', () => {
      const failed = 'credential_delivery_jobs_failed_total{outcome="REJECTED"}';
      const leases = 'credential_delivery_leases_expired_total';
      expect(
        firing([scrape(0, { [failed]: 0, [leases]: 0 }), scrape(1, { [failed]: 1, [leases]: 0 })]),
      ).toEqual(['credential_delivery_terminal_failure']);
      expect(
        firing([scrape(0, { [failed]: 2, [leases]: 0 }), scrape(1, { [failed]: 2, [leases]: 1 })]),
      ).toEqual(['credential_delivery_lease_expired']);
      expect(
        firing([scrape(0, { [failed]: 2, [leases]: 1 }), scrape(1, { [failed]: 2, [leases]: 1 })]),
      ).toEqual([]);
    });

    it('reads a counter that fell as a process that restarted and counted again', () => {
      const failed = 'credential_delivery_jobs_failed_total{outcome="SCHEDULE_EXHAUSTED"}';
      expect(firing([scrape(0, { [failed]: 5 }), scrape(1, { [failed]: 1 })])).toContain(
        'credential_delivery_terminal_failure',
      );
    });
  });

  describe('a provider that fails (Provider down)', () => {
    const history = (accepted: number, rejected: number, unknown = 0, span = 10): Scrape[] => [
      scrape(0, {
        [attempts('SMS', 'ACCEPTED')]: 0,
        [attempts('SMS', 'REJECTED')]: 0,
        [attempts('SMS', 'UNKNOWN')]: 0,
      }),
      scrape(span, {
        [attempts('SMS', 'ACCEPTED')]: accepted,
        [attempts('SMS', 'REJECTED')]: rejected,
        [attempts('SMS', 'UNKNOWN')]: unknown,
      }),
    ];

    // Break caught: a percentage judged on too few attempts (section 3.2a), which is noise reported as an outage.
    it('judges no percentage below 20 attempts', () => {
      expect(firing(history(10, 9))).not.toContain('provider_down_sms_success_rate');
      expect(firing(history(15, 4))).not.toContain('provider_down_sms_failure_rate');
    });

    it('warns above 5% failures and is SEV-2 below 80% success, counting a timeout as a failure', () => {
      expect(firing(history(19, 1, 0, 15))).toEqual([]);
      expect(firing(history(18, 1, 1, 15))).toEqual(['provider_down_sms_failure_rate']);
      expect(firing(history(15, 3, 2))).toEqual([
        'provider_down_sms_failure_rate',
        'provider_down_sms_success_rate',
      ]);
    });

    // Break caught: the volume-free tripwire missing a quiet outage, or firing on a run a success broke.
    it('is SEV-2 on five failures in a row at any volume, and not when a success broke the run', () => {
      const run = (counts: readonly [number, number][]) =>
        counts.map(([accepted, failed], minute) =>
          scrape(minute, {
            [attempts('EMAIL', 'ACCEPTED')]: accepted,
            [attempts('EMAIL', 'REJECTED')]: failed,
          }),
        );
      expect(
        firing(
          run([
            [1, 0],
            [1, 2],
            [1, 5],
          ]),
        ),
      ).toEqual(['provider_down_email_consecutive_failures']);
      expect(
        firing(
          run([
            [1, 0],
            [1, 2],
            [2, 4],
            [2, 6],
          ]),
        ),
      ).toEqual([]);
    });
  });

  describe('the attestation trust data (Attestation trust data aging)', () => {
    const TRUST = 'attestation_trust_data_age_seconds';
    const ROOTS = 'attestation_trust_roots_load_failures_total';

    it('warns past 12 hours and is SEV-2 past 24 hours, judged on the oldest instance', () => {
      const at = (hours: number, instance: string) =>
        scrape(0, { [TRUST]: hours * 3600, [ROOTS]: 0 }, instance);
      expect(firing([at(11, 'verifier-1'), at(12, 'verifier-2')])).toEqual([]);
      expect(firing([at(1, 'verifier-1'), at(12.01, 'verifier-2')])).toEqual([
        'attestation_trust_data_aging_warning',
      ]);
      expect(firing([at(24.01, 'verifier-1'), at(1, 'verifier-2')])).toEqual([
        'attestation_trust_data_aging_critical',
        'attestation_trust_data_aging_warning',
      ]);
    });

    it('is SEV-2 when the accepted roots could not be loaded', () => {
      expect(
        firing([
          scrape(0, { [TRUST]: 60, [ROOTS]: 0 }, 'v'),
          scrape(1, { [TRUST]: 120, [ROOTS]: 1 }, 'v'),
        ]),
      ).toEqual(['attestation_trust_data_aging_critical']);
    });
  });

  // Break caught: a series renamed in the catalogue, or a label value taken out of it, that the rules still read by the old name: they would
  // never fire again, and nothing would fail.
  it('read only series the catalogue defines or the verifier serves, and label values the catalogue allows', () => {
    const source = readFileSync(resolve(import.meta.dirname, 'alert-rules.ts'), 'utf8');
    const verifier = new Set([
      'attestation_trust_data_age_seconds',
      'attestation_trust_roots_load_failures_total',
    ]);
    const named = [
      ...new Set(
        [...source.matchAll(/'([a-z]+(?:_[a-z]+)*_(?:total|seconds))'/g)].map((m) => m[1]),
      ),
    ];
    expect(named.length).toBeGreaterThanOrEqual(6);
    for (const name of named) {
      expect(
        name !== undefined && (name in METRIC_DEFINITIONS || verifier.has(name)),
        `${String(name)} is neither in the catalogue nor served by the verifier`,
      ).toBe(true);
    }
    const attempts = METRIC_DEFINITIONS.credential_delivery_attempts_total.labels;
    expect(attempts.channel).toEqual(expect.arrayContaining(['EMAIL', 'SMS']));
    expect(attempts.result).toEqual(expect.arrayContaining(['ACCEPTED', 'REJECTED', 'UNKNOWN']));
  });

  // Break caught: a threshold changed in the rules and not in the document that owns it, or the other way round.
  it('take every number from OBSERVABILITY_AND_RECOVERY.md section 3.2 and 3.2a, which still states them', () => {
    const document = readFileSync(
      resolve(import.meta.dirname, '../../../../../architecture/OBSERVABILITY_AND_RECOVERY.md'),
      'utf8',
    );
    const row = (domain: string): string =>
      document.split('\n').find((line) => line.startsWith(`| **${domain}**|`)) ?? '';
    expect(row('Queue')).toContain('oldest message **>2 minutes** for 15 minutes');
    expect(row('Queue')).toContain('blocking or operational oldest **>10 minutes**');
    expect(row('Provider')).toContain(
      'failure rate **>5%** for 15 minutes across **at least 20 attempts**',
    );
    expect(row('Provider')).toContain(
      'success rate **<80%** for 10 minutes across **at least 20 attempts**',
    );
    expect(row('Provider')).toContain('**five consecutive failures** regardless of volume');
    expect(row('Attestation trust data')).toContain('older than 12 hours');
    expect(row('Attestation trust data')).toContain(
      'older than 24 hours**, or the accepted roots cannot be loaded',
    );
    expect(row('Dead letters')).toContain('**any** financial or security-sensitive dead letter');
    // The business texts (decided by the Product Owner on 30 October 2026).
    expect(row('Business texts')).toContain(
      'the oldest due text or envelope **>5 minutes** for 15 minutes',
    );
    expect(row('Business texts')).toContain(
      '**>10%** of the sends in 15 minutes across **at least 20 attempts**',
    );
    expect(row('Business texts')).toContain('a relay ending in `SCOPE_MISMATCH`');
    expect(document).toContain('| **Text messages** *(30 October 2026)*|');
    expect(document).toContain('| **Provider percentage thresholds**| **20 provider attempts**|');
    expect(new Set(ALERT_RULES.map((rule) => rule.id)).size).toBe(ALERT_RULES.length);
    // The failure backstop (S1.28, D-A1; a reading recorded for the Product Owner): the document states the two conditions the rules judge.
    expect(row('Failure backstop')).toContain('missing or unusable');
    expect(row('Failure backstop')).toContain(
      '**no check has completed for 30 minutes** while some failed',
    );
    expect(document).toContain('| **Failure backstop** *(12 November 2026)*|');
    // The evidence scanner (Run A2, D-A6; SEV-2 is a reading recorded for the Product Owner): the document states the two conditions the rules judge.
    expect(row('Evidence scanner')).toContain('**no scanner is configured**');
    expect(row('Evidence scanner')).toContain(
      'scans unavailable for **15 minutes** with **none clean** in that time',
    );
    // Run B, D-B3: and the two the Product Owner added, any flagged scan and any flagged object that could not be removed.
    expect(row('Evidence scanner')).toContain('**any** scan that flagged a file');
    expect(row('Evidence scanner')).toContain('**any** flagged object that could not be removed');
    expect(document).toContain('| **Evidence scanner** *(12 November 2026)*|');
    expect(document).toContain(
      '### 4.3b The evidence scanner cannot be reached or is not configured',
    );
  });
});

describe('the alert rules of the evidence scanner (Run A2, D-A6)', () => {
  const scans = (outcome: string) => `evidence_scans_total{outcome="${outcome}"}`;
  const at = (minutes: number, counts: Partial<Record<string, number>>, instance = 'api-1') =>
    scrape(
      minutes,
      Object.fromEntries(
        ['CLEAN', 'FLAGGED', 'UNAVAILABLE', 'NOT_CONFIGURED'].map((outcome) => [
          scans(outcome),
          counts[outcome] ?? 0,
        ]),
      ),
      instance,
    );

  // Break caught: a production that has no scanner and stores nothing, with nobody told.
  it('fires at once when a rider tried to complete evidence and no scanner is configured', () => {
    expect(firing([at(0, {}), at(5, { NOT_CONFIGURED: 1 })])).toEqual([
      'evidence_scanner_not_configured',
    ]);
    // And stops when no more arrive for the window: the counter only grows, the rule looks at the last fifteen minutes.
    expect(
      firing([
        at(0, { NOT_CONFIGURED: 1 }),
        at(20, { NOT_CONFIGURED: 1 }),
        at(40, { NOT_CONFIGURED: 1 }),
      ]),
    ).toEqual([]);
  });

  // Break caught: a scanner that is down for a quarter of an hour, with nothing scanned clean, and nobody paged; and the reverse, a single failure that a retry cured, paging.
  it('fires when scans were unavailable for fifteen minutes and none was clean, and not for a blip a clean scan followed', () => {
    expect(firing([at(0, {}), at(10, { UNAVAILABLE: 1 }), at(15, { UNAVAILABLE: 3 })])).toEqual([
      'evidence_scanner_unavailable',
    ]);
    expect(
      firing([at(0, {}), at(10, { UNAVAILABLE: 1 }), at(15, { UNAVAILABLE: 1, CLEAN: 1 })]),
    ).toEqual([]);
    expect(firing([at(0, { CLEAN: 5 }), at(15, { CLEAN: 9 })])).toEqual([]);
  });

  // Break caught: a flagged file paging as an OUTAGE, which it is not (the scanner worked): the two outage rules stay quiet. Run B, D-B3 (13 November 2026): a flagged file is a security
  // fact all the same, so a rule of its own fires for it (this assertion was `[]` until then).
  it('does not read flagged files as an outage, and fires the rule of their own for them', () => {
    expect(firing([at(0, {}), at(15, { FLAGGED: 7, CLEAN: 3 })])).toEqual([
      'evidence_scan_flagged',
    ]);
  });

  // Break caught (D-B3; fails on 6547d90: there is no such rule): a flagged upload nobody is told of, a rule that needs more than one, or one that never stops.
  it('fires for any one flagged scan, and stops when none arrives for the window', () => {
    expect(firing([at(0, {}), at(5, { FLAGGED: 1 })])).toEqual(['evidence_scan_flagged']);
    // The scan was at minute 5: by minute 40 it is outside the last fifteen minutes (a counter only grows, so a window that never closed would fire for ever).
    expect(firing([at(0, {}), at(5, { FLAGGED: 1 }), at(40, { FLAGGED: 1 })])).toEqual([]);
    expect(firing([at(0, { CLEAN: 4 }), at(15, { CLEAN: 9 })])).toEqual([]);
  });

  // Break caught (D-B3): an object the scanner flagged that the platform could not take away, which may still sit in the bucket, left unsaid; and the reverse, a removal that worked paging.
  it('fires for any flagged object that could not be removed, and not for one that was', () => {
    const removals = (outcome: string) => `evidence_object_removals_total{outcome="${outcome}"}`;
    const afterwards = (minutes: number, failed: number, removed: number) =>
      scrape(minutes, { [removals('FAILED')]: failed, [removals('REMOVED')]: removed });
    expect(firing([afterwards(0, 0, 0), afterwards(10, 1, 0)])).toEqual([
      'evidence_flagged_object_not_removed',
    ]);
    expect(firing([afterwards(0, 0, 0), afterwards(10, 0, 3)])).toEqual([]);
    // The failure was at minute 5, and by minute 40 it is outside the last fifteen minutes.
    expect(firing([afterwards(0, 0, 0), afterwards(5, 1, 0), afterwards(40, 1, 0)])).toEqual([]);
  });

  it('reads every instance of the API and fires when any one has the fault', () => {
    expect(
      firing([
        at(0, {}, 'api-1'),
        at(0, {}, 'api-2'),
        at(15, { CLEAN: 4 }, 'api-1'),
        at(15, { UNAVAILABLE: 2 }, 'api-2'),
      ]),
    ).toEqual(['evidence_scanner_unavailable']);
  });

  it('names the runbook of the document and a severity of the Product Owner’s table', () => {
    const rules = ALERT_RULES.filter((rule) => rule.alert === 'Evidence scanner');
    expect(rules.map((rule) => rule.id).toSorted()).toEqual([
      'evidence_flagged_object_not_removed',
      'evidence_scan_flagged',
      'evidence_scanner_not_configured',
      'evidence_scanner_unavailable',
    ]);
    for (const rule of rules) {
      expect(rule.runbook).toBe('§4.3b');
      expect(rule.severity).toBe('SEV-2');
    }
  });
});

describe('the alert rules of the failure backstop (S1.28, D-A1)', () => {
  const UNUSABLE = 'pickup_backstop_unusable_hubs';
  const runs = (outcome: string) => `pickup_backstop_runs_total{outcome="${outcome}"}`;

  // Break caught: a lane that cannot judge a hub and says nothing, which is the one thing the Product Owner ruled out ("never silently").
  it('fires when the latest check could not judge a hub, and stops when a later check judges them all', () => {
    expect(firing([scrape(0, { [UNUSABLE]: 1 })])).toEqual(['failure_backstop_threshold_unusable']);
    expect(firing([scrape(0, { [UNUSABLE]: 2 }), scrape(15, { [UNUSABLE]: 1 })])).toEqual([
      'failure_backstop_threshold_unusable',
    ]);
    expect(firing([scrape(0, { [UNUSABLE]: 1 }), scrape(15, { [UNUSABLE]: 0 })])).toEqual([]);
  });

  // Break caught: a worker that does not serve the gauge yet (the lane has not completed a check), read as one with hubs it cannot judge, or as one with none.
  it('does not fire for a worker that serves no such gauge', () => {
    expect(firing([scrape(0, { [AGE]: 0 })])).toEqual([]);
    expect(firing([scrape(0, {}), scrape(15, {})])).toEqual([]);
  });

  // Break caught: a lane that raises on every check and is never noticed, or one that raised once on a blip and pages.
  it('fires when checks have failed for half an hour and none completed, and not for a blip a later check cured', () => {
    const history = (checked: number, failed: number): Scrape[] => [
      scrape(0, { [runs('CHECKED')]: 0, [runs('FAILED')]: 0 }),
      scrape(15, { [runs('CHECKED')]: 0, [runs('FAILED')]: 1 }),
      scrape(30, { [runs('CHECKED')]: checked, [runs('FAILED')]: failed }),
    ];
    expect(firing(history(0, 2))).toEqual(['failure_backstop_not_checking']);
    expect(firing(history(1, 1))).toEqual([]);
    expect(firing(history(2, 0))).toEqual([]);
  });

  // Break caught: a counter that only grows with successful checks read as a failure.
  it('does not fire for a lane that checks as it should', () => {
    expect(
      firing([
        scrape(0, { [runs('CHECKED')]: 0, [runs('FAILED')]: 0, [UNUSABLE]: 0 }),
        scrape(15, { [runs('CHECKED')]: 1, [runs('FAILED')]: 0, [UNUSABLE]: 0 }),
        scrape(30, { [runs('CHECKED')]: 2, [runs('FAILED')]: 0, [UNUSABLE]: 0 }),
      ]),
    ).toEqual([]);
  });
});

describe('the alert rules of the pickup and hub failure modes (S1.53; F-31)', () => {
  const runs = (outcome: string) => `pickup_backstop_runs_total{outcome="${outcome}"}`;
  const alive = { credential_delivery_oldest_due_age_seconds: 0 };
  /** The day-end lane of the same worker, checking every 15 minutes (SLICE-002): these rules are not its own. */
  const dayEnd = (minutes: number) => ({
    'delivery_day_end_runs_total{outcome="CHECKED"}': Math.floor(minutes / 15) + 1,
  });
  /** A worker whose backstop runs every 15 minutes, as it does. */
  const worker = (minutes: number, counts: Record<string, number> = {}) =>
    scrape(minutes, {
      ...alive,
      ...dayEnd(minutes),
      [runs('CHECKED')]: Math.floor(minutes / 15) + 1,
      ...counts,
    });
  /** A worker that is alive and whose backstop has completed no run. */
  const stalled = (minutes: number) => scrape(minutes, { ...alive, ...dayEnd(minutes) });
  const every = (minutes: number, step: number, make: (minute: number) => Scrape) =>
    Array.from({ length: minutes / step + 1 }, (_, index) => make(index * step));

  // Break caught: a backstop that stopped running with nobody told (a stalled job is not a failing one: the older rule needs a failed run), or one that is paged for the ordinary quarter of an hour between runs.
  it('says the backstop is late when a live worker has completed no run in 30 minutes, and not when it runs every 15', () => {
    expect(firing(every(30, 5, stalled))).toEqual(['failure_backstop_job_late']);
    // Runs of either outcome count as the job being on time: the failing lane has its own, narrower alert.
    expect(firing(every(30, 5, worker))).toEqual([]);
    expect(
      firing(
        every(45, 5, (minute) =>
          scrape(minute, {
            ...alive,
            ...dayEnd(minute),
            [runs('FAILED')]: Math.floor(minute / 15) + 1,
          }),
        ),
      ),
    ).toEqual(['failure_backstop_not_checking']);
    // A history that does not reach back 30 minutes judges nothing, and an instance that does not serve the worker's gauge (an API) is not a worker.
    expect(firing(every(25, 5, stalled))).toEqual([]);
    expect(firing(Array.from({ length: 8 }, (_, index) => scrape(index * 5, {}, 'api-1')))).toEqual(
      [],
    );
    // It is SEV-2, as the document's row of scheduled jobs says.
    expect(ALERT_RULES.find((rule) => rule.id === 'failure_backstop_job_late')?.severity).toBe(
      'SEV-2',
    );
  });

  // Break caught: a refused handover counted nowhere, or one raised again for a refusal long past.
  it('says a handover was refused when one was in the last quarter of an hour, and not for one before it', () => {
    const refusals = 'hub_handover_refusals_total{reason="STATE_CONFLICT"}';
    expect(firing([worker(0, { [refusals]: 0 }), worker(10, { [refusals]: 1 })])).toEqual([
      'hub_handover_refused',
    ]);
    expect(
      firing([
        worker(0, { [refusals]: 1 }),
        worker(20, { [refusals]: 1 }),
        worker(40, { [refusals]: 1 }),
      ]),
    ).toEqual([]);
  });

  // Break caught: a handset that sends what it did not declare, noticed only when the officers do; or paged for a single bad upload.
  it('says uploads are refused at three in 15 minutes and not at two, and that captures expire at ten in an hour and not at nine', () => {
    const refused = 'evidence_uploads_refused_total{rule="checksum"}';
    expect(firing([worker(0, { [refused]: 0 }), worker(10, { [refused]: 3 })])).toEqual([
      'evidence_uploads_refused',
    ]);
    expect(firing([worker(0, { [refused]: 0 }), worker(10, { [refused]: 2 })])).toEqual([]);
    const expired = 'evidence_uploads_expired_total';
    expect(firing([worker(0, { [expired]: 0 }), worker(50, { [expired]: 10 })])).toEqual([
      'evidence_uploads_expired',
    ]);
    expect(firing([worker(0, { [expired]: 0 }), worker(50, { [expired]: 9 })])).toEqual([]);
  });

  // Break caught: a threshold changed in the rules and not in the document that owns it, or the other way round; and a runbook the rules point to that the document does not have.
  it('states in OBSERVABILITY_AND_RECOVERY.md every threshold the rules judge and has the runbook each points to', () => {
    const document = readFileSync(
      resolve(import.meta.dirname, '../../../../../architecture/OBSERVABILITY_AND_RECOVERY.md'),
      'utf8',
    );
    const row = (domain: string): string =>
      document.split('\n').find((line) => line.startsWith(`| **${domain}**|`)) ?? '';
    expect(row('Pickup and hub')).toContain(
      'a rider\u2019s hub handover **refused** in the last 15 minutes',
    );
    expect(row('Pickup and hub')).toContain(
      '**three or more** stored evidence objects refused in 15 minutes',
    );
    expect(row('Pickup and hub')).toContain(
      '**ten or more** abandoned evidence captures expired in an hour',
    );
    expect(row('Scheduled jobs')).toContain('a critical scheduled job **>15 minutes late**');
    expect(document).toContain('The failure backstop is a critical scheduled job');
    expect(document).toContain('### 4.3c A hub handover was refused or an intake is stuck');
    expect(document).toContain('### 4.3d Evidence uploads are refused or abandoned');
    expect(document).toContain('pickup_handshake_outcomes_total');
    for (const rule of ALERT_RULES) {
      const heading = rule.runbook.replace('§', '### ');
      expect(document, rule.id).toContain(heading);
    }
  });

  // The handshake's ratio is plotted from the counters; this holds that the closings it is made of are the ones the document names.
  it('has the three closings of a handshake that the ratio of the document is made of', () => {
    expect(METRIC_DEFINITIONS.pickup_handshake_outcomes_total.labels.outcome).toEqual([
      'PORTAL_ACCEPTED',
      'SMS_FALLBACK_REQUESTED',
      'OPS_OVERRIDE',
    ]);
  });
});

describe('the alert rules of vendor administration (SLICE-008, S8.30)', () => {
  const conflicts = (act: string) => `vendor_decision_conflicts_total{act="${act}"}`;
  const suspensions = (result: string) => `vendor_suspensions_total{result="${result}"}`;
  const refusals = (rule: string) => `vendor_escalations_refused_total{rule="${rule}"}`;
  const suppressed = (reason: string) => `notification_suppressed_total{reason="${reason}"}`;
  /** One scrape of an API with the stale-decision counters at the counts given (the exposition writes every act, a zero for the ones that did not move). */
  const decisions = (
    minutes: number,
    counts: Partial<Record<VendorDecisionAct, number>>,
    instance = 'api-1',
  ): Scrape =>
    scrape(
      minutes,
      Object.fromEntries(VENDOR_DECISION_ACTS.map((act) => [conflicts(act), counts[act] ?? 0])),
      instance,
    );
  /** One scrape with the suspension counters at the counts given. */
  const suspended = (minutes: number, items: number, nothing: number): Scrape =>
    scrape(minutes, {
      [suspensions('HELD_ITEMS')]: items,
      [suspensions('HELD_NOTHING')]: nothing,
    });

  // Break caught: a screen that shows an old record, refused again and again with nobody told; and the reverse, two officers who acted at once (one refusal: the rule working) paging.
  it('fires at five decisions refused as stale in 15 minutes, counted across the acts, and not at four', () => {
    expect(firing([decisions(0, {}), decisions(10, { APPLICATION: 5 })])).toEqual([
      'vendor_decisions_conflicting',
    ]);
    expect(
      firing([decisions(0, {}), decisions(10, { APPLICATION: 2, SUSPENSION: 2, HELD_ITEM: 1 })]),
    ).toEqual(['vendor_decisions_conflicting']);
    expect(firing([decisions(0, {}), decisions(10, { APPLICATION: 4 })])).toEqual([]);
    expect(firing([decisions(0, {}), decisions(10, { ALLOWANCE: 1 })])).toEqual([]);
  });

  // Break caught: an act added to the vocabulary that the rule does not read, so that a stale screen on it never pages.
  it.each(VENDOR_DECISION_ACTS)('counts the decisions refused as stale on the act %s', (act) => {
    expect(firing([decisions(0, {}), decisions(10, { [act]: 5 })])).toEqual([
      'vendor_decisions_conflicting',
    ]);
  });

  // Break caught: a window that never closes (a counter only grows, so five refusals of last week would page for ever), and one that is not a quarter of an hour.
  it('judges the last 15 minutes: five over an hour are not five in 15 minutes, and five that are over are no longer firing', () => {
    expect(
      firing([
        decisions(0, {}),
        decisions(5, { APPLICATION: 5 }),
        decisions(40, { APPLICATION: 5 }),
      ]),
    ).toEqual([]);
    expect(
      firing([
        decisions(0, {}),
        decisions(5, { APPLICATION: 3 }),
        decisions(35, { APPLICATION: 5 }),
        decisions(40, { APPLICATION: 5 }),
      ]),
    ).toEqual([]);
    expect(
      firing([
        decisions(0, {}),
        decisions(5, { APPLICATION: 5 }),
        decisions(15, { APPLICATION: 5 }),
      ]),
    ).toEqual(['vendor_decisions_conflicting']);
  });

  it('reads a counter that fell as an API that restarted and counted again', () => {
    expect(firing([decisions(0, { APPLICATION: 9 }), decisions(5, { APPLICATION: 5 })])).toEqual([
      'vendor_decisions_conflicting',
    ]);
  });

  // Break caught: a vendor with an order in flight suspended and nothing held, with nobody told; and the reverse, the ordinary suspension that held its orders paging.
  it('fires for a suspension that held nothing, and not for one that held an item', () => {
    expect(firing([suspended(0, 0, 0), suspended(5, 0, 1)])).toEqual([
      'vendor_suspension_held_nothing',
    ]);
    expect(firing([suspended(0, 0, 0), suspended(5, 9, 0)])).toEqual([]);
    // One that was there before the window, or already counted when the history began, is not a new finding.
    expect(firing([suspended(0, 0, 1), suspended(5, 0, 1)])).toEqual([]);
    expect(firing([suspended(0, 0, 0), suspended(5, 0, 1), suspended(40, 0, 1)])).toEqual([]);
  });

  // Break caught: an escalation refused with the item left held and nobody told; and a rule the refusal can name that the alert does not read.
  it.each(ESCALATION_NOTICE_RULES)(
    'fires for an escalation refused by the rule %s, and stops when none arrives for the window',
    (rule) => {
      expect(
        firing([scrape(0, { [refusals(rule)]: 0 }), scrape(5, { [refusals(rule)]: 1 })]),
      ).toEqual(['vendor_escalation_refused_for_notice']);
      expect(
        firing([
          scrape(0, { [refusals(rule)]: 0 }),
          scrape(5, { [refusals(rule)]: 1 }),
          scrape(40, { [refusals(rule)]: 1 }),
        ]),
      ).toEqual([]);
    },
  );

  // Break caught: the email that was recorded and never delivered going unsaid; and the reverse, the other reasons a message is held back (the wording not approved, a limit, a switch), which are
  // ordinary with a real provider, paging as an undelivered email.
  it('fires for a message held back as CHANNEL_NOT_AVAILABLE, and for no other reason a message is held back', () => {
    expect(
      firing([
        scrape(0, { [suppressed('CHANNEL_NOT_AVAILABLE')]: 0 }),
        scrape(5, { [suppressed('CHANNEL_NOT_AVAILABLE')]: 1 }),
      ]),
    ).toEqual(['vendor_notice_email_not_delivered']);
    const others = SUPPRESSION_REASONS.filter((reason) => reason !== 'CHANNEL_NOT_AVAILABLE');
    expect(others.length).toBeGreaterThanOrEqual(8);
    for (const reason of others) {
      expect(
        firing([scrape(0, { [suppressed(reason)]: 0 }), scrape(5, { [suppressed(reason)]: 9 })]),
        reason,
      ).toEqual([]);
    }
  });

  // The four rules judge the whole service (D-08-15 (3), the Product Owner's ruling of 6 December 2026, as SLICE-009's stale-decision rule does). Break caught: a figure the document states for the service
  // evaluated for each process, so that three refusals counted by one API process and two by another (five, to the officers who met them) never page; and a quiet instance hiding a faulty one.
  it('counts the stale decisions of the whole service: three on one instance and two on another are five, two and two are not, and five on one are five', () => {
    expect(
      firing([
        decisions(0, {}, 'api-1'),
        decisions(0, {}, 'api-2'),
        decisions(10, { APPLICATION: 3 }, 'api-1'),
        decisions(10, { SUSPENSION: 2 }, 'api-2'),
      ]),
    ).toEqual(['vendor_decisions_conflicting']);
    expect(
      firing([
        decisions(0, {}, 'api-1'),
        decisions(0, {}, 'api-2'),
        decisions(10, { APPLICATION: 2 }, 'api-1'),
        decisions(10, { SUSPENSION: 2 }, 'api-2'),
      ]),
    ).toEqual([]);
    expect(
      firing([
        decisions(0, {}, 'api-1'),
        decisions(0, {}, 'api-2'),
        decisions(10, {}, 'api-1'),
        decisions(10, { SUSPENSION: 5 }, 'api-2'),
      ]),
    ).toEqual(['vendor_decisions_conflicting']);
  });

  // Break caught: an instance that stopped answering with a finding counted keeping the alert firing for as long as it says nothing, its last growth judged in a window that ends at its own last reading. Here
  // api-2 counted its finding 25 minutes ago and has said nothing since: the finding is not in the service's last quarter of an hour. The same finding counted by an instance that still answers pages.
  it.each([
    ['vendor_decisions_conflicting', conflicts('APPLICATION'), 5],
    ['vendor_suspension_held_nothing', suspensions('HELD_NOTHING'), 1],
    ['vendor_escalation_refused_for_notice', refusals(ESCALATION_NOTICE_RULES[0]), 1],
    ['vendor_notice_email_not_delivered', suppressed('CHANNEL_NOT_AVAILABLE'), 1],
  ] as const)(
    'counts for %s an instance that has said nothing for the whole window as having counted nothing in it',
    (id, series, count) => {
      const history = [
        scrape(0, { [series]: 0 }, 'api-1'),
        scrape(0, { [series]: 0 }, 'api-2'),
        scrape(5, { [series]: count }, 'api-2'),
        scrape(30, { [series]: 0 }, 'api-1'),
      ];
      expect(firing(history)).toEqual([]);
      expect(firing([...history, scrape(31, { [series]: count }, 'api-1')])).toEqual([id]);
    },
  );

  // Break caught: the setup link of an approved vendor that is never delivered paging twice, once as the credential rows' dead letter and once as a rule of this slice's. The vendor rules read no credential
  // series, so a credential message that failed fires the credential rows alone.
  it('does not page again for a setup link that was never delivered: that is the Credential delivery alert alone', () => {
    const failed = 'credential_delivery_jobs_failed_total{outcome="REJECTED"}';
    expect(
      firing([
        scrape(0, { [failed]: 0, [attempts('EMAIL', 'REJECTED')]: 0 }),
        scrape(1, { [failed]: 1, [attempts('EMAIL', 'REJECTED')]: 1 }),
      ]),
    ).toEqual(['credential_delivery_terminal_failure']);
  });

  it('are the four rules of the Vendor administration row, SEV-3, with the runbook of section 4.3e', () => {
    const rules = ALERT_RULES.filter((rule) => rule.alert === 'Vendor administration');
    expect(rules.map((rule) => rule.id).toSorted()).toEqual([
      'vendor_decisions_conflicting',
      'vendor_escalation_refused_for_notice',
      'vendor_notice_email_not_delivered',
      'vendor_suspension_held_nothing',
    ]);
    for (const rule of rules) {
      expect(rule.runbook, rule.id).toBe('§4.3e');
      expect(rule.severity, rule.id).toBe('SEV-3');
    }
  });

  // Break caught: a figure changed in the rules and not in the document that owns it, or the other way round; and a runbook the rules point to that the document does not have.
  it('states in OBSERVABILITY_AND_RECOVERY.md the figures the rules judge, and has the runbook they point to', () => {
    const document = readFileSync(
      resolve(import.meta.dirname, '../../../../../architecture/OBSERVABILITY_AND_RECOVERY.md'),
      'utf8',
    ).replaceAll('\r', '');
    const line = (start: string): string =>
      document.split('\n').find((candidate) => candidate.startsWith(start)) ?? '';
    const table = line('| **Vendor administration** *(3 December 2026)*|');
    const thresholds = line('| **Vendor administration**|');
    expect(table).toContain('**five or more** decisions on vendor records refused in 15 minutes');
    expect(table).toContain('**a suspension that held no item**');
    expect(table).toContain('**an escalation of a held parcel refused**');
    expect(table).toContain('**an email recorded and not delivered**');
    expect(table).toContain('**The setup link of an approved vendor that is never delivered**');
    expect(thresholds).toContain(
      '**five or more** decisions on vendor records refused as stale in 15 minutes',
    );
    expect(thresholds).toContain('**any** suspension that held no item');
    expect(thresholds).toContain('**any** escalation refused for want of a notice');
    expect(thresholds).toContain('**any** email recorded and not delivered');
    expect(document).toContain(
      '### 4.3e A vendor administration act was refused, or a suspension held nothing',
    );
    expect(document).toContain('notification_suppressed_total{reason="CHANNEL_NOT_AVAILABLE"}');
  });
});

describe('the alert rules of identity administration (SLICE-009, S9.33)', () => {
  const conflicts = (act: string) => `identity_decision_conflicts_total{act="${act}"}`;
  const successors = (rule: string) => `staff_offboarding_refused_total{rule="${rule}"}`;
  const removals = (act: string, outcome = 'ROLLED_BACK') =>
    `identity_access_removals_failed_total{act="${act}",outcome="${outcome}"}`;
  const standing = (principal: string, status: string) =>
    `identity_sign_in_refused_for_standing_total{principal="${principal}",standing="${status}"}`;
  /** One scrape of an API with the stale-decision counters at the counts given (the exposition writes every act, a zero for the ones that did not move). */
  const decisions = (
    minutes: number,
    counts: Partial<Record<IdentityDecisionAct, number>>,
    instance = 'api-1',
  ): Scrape =>
    scrape(
      minutes,
      Object.fromEntries(IDENTITY_DECISION_ACTS.map((act) => [conflicts(act), counts[act] ?? 0])),
      instance,
    );
  const severities = (history: readonly Scrape[]): string[] =>
    firingAlerts(history).map((rule) => rule.severity);

  // Break caught: a screen that shows an old record, refused again and again with nobody told; and the reverse, two officers who acted at once (one refusal: the rule working) paging.
  it('fires at five decisions refused as stale in 15 minutes, counted across the acts, and not at four', () => {
    expect(firing([decisions(0, {}), decisions(10, { RIDER_DECISION: 5 })])).toEqual([
      'identity_decisions_conflicting',
    ]);
    expect(
      firing([
        decisions(0, {}),
        decisions(10, { RIDER_SUSPENSION: 2, STAFF_OFFBOARDING: 2, BUNDLE_DECISION: 1 }),
      ]),
    ).toEqual(['identity_decisions_conflicting']);
    expect(firing([decisions(0, {}), decisions(10, { RIDER_DECISION: 4 })])).toEqual([]);
    expect(firing([decisions(0, {}), decisions(10, { BUNDLE_PROPOSAL: 1 })])).toEqual([]);
    expect(severities([decisions(0, {}), decisions(10, { RIDER_DECISION: 5 })])).toEqual(['SEV-3']);
  });

  // Break caught: an act added to the vocabulary that the rule does not read, so that a stale screen on it never pages.
  it.each(IDENTITY_DECISION_ACTS)('counts the decisions refused as stale on the act %s', (act) => {
    expect(firing([decisions(0, {}), decisions(10, { [act]: 5 })])).toEqual([
      'identity_decisions_conflicting',
    ]);
  });

  // Break caught: a window that never closes (a counter only grows, so five refusals of last week would page for ever), and one that is not a quarter of an hour.
  it('judges the last 15 minutes: five over an hour are not five in 15 minutes, and five that are over are no longer firing', () => {
    expect(
      firing([
        decisions(0, {}),
        decisions(5, { RIDER_DECISION: 5 }),
        decisions(40, { RIDER_DECISION: 5 }),
      ]),
    ).toEqual([]);
    expect(
      firing([
        decisions(0, {}),
        decisions(5, { RIDER_DECISION: 3 }),
        decisions(35, { RIDER_DECISION: 5 }),
        decisions(40, { RIDER_DECISION: 5 }),
      ]),
    ).toEqual([]);
    expect(
      firing([
        decisions(0, {}),
        decisions(5, { RIDER_DECISION: 5 }),
        decisions(15, { RIDER_DECISION: 5 }),
      ]),
    ).toEqual(['identity_decisions_conflicting']);
    // Twenty-five minutes after the fifth refusal is outside the quarter of an hour, and a window of half an hour would still see it.
    expect(
      firing([
        decisions(0, {}),
        decisions(5, { RIDER_DECISION: 5 }),
        decisions(25, { RIDER_DECISION: 5 }),
      ]),
    ).toEqual([]);
  });

  it('reads a counter that fell as an API that restarted and counted again', () => {
    expect(
      firing([decisions(0, { RIDER_DECISION: 9 }), decisions(5, { RIDER_DECISION: 5 })]),
    ).toEqual(['identity_decisions_conflicting']);
  });

  // Break caught: a retirement refused for want of successors with the administrator left active and nobody told; a rule the refusal can name that the alert does not read; and an alert that never ends.
  it.each(SUCCESSOR_REFUSAL_RULES)(
    'fires, as SEV-3, for a retirement refused by the rule %s, and stops when none arrives for the window',
    (rule) => {
      const first = [scrape(0, { [successors(rule)]: 0 }), scrape(5, { [successors(rule)]: 1 })];
      expect(firing(first)).toEqual(['staff_offboarding_refused_for_successors']);
      expect(severities(first)).toEqual(['SEV-3']);
      // Still firing a quarter of an hour in, over once the window has passed (twenty-five minutes is outside a quarter of an hour, and inside half an hour).
      expect(firing([...first, scrape(15, { [successors(rule)]: 1 })])).toEqual([
        'staff_offboarding_refused_for_successors',
      ]);
      expect(firing([...first, scrape(25, { [successors(rule)]: 1 })])).toEqual([]);
      expect(firing([...first, scrape(40, { [successors(rule)]: 1 })])).toEqual([]);
    },
  );

  // Break caught: an act that ends someone's access failing and rolling back with the person left working, and nobody told; the severity read as a warning; an act the rule does not read; and an alert that never ends.
  it.each(IDENTITY_ACCESS_REMOVAL_ACTS)(
    'fires, as SEV-2, for any failure of the act %s that ends access and is known to have rolled back, and stops when none arrives for the window',
    (act) => {
      const first = [scrape(0, { [removals(act)]: 0 }), scrape(5, { [removals(act)]: 1 })];
      expect(firing(first)).toEqual(['identity_access_removal_failed']);
      expect(severities(first)).toEqual(['SEV-2']);
      expect(firing([...first, scrape(15, { [removals(act)]: 1 })])).toEqual([
        'identity_access_removal_failed',
      ]);
      expect(firing([...first, scrape(25, { [removals(act)]: 1 })])).toEqual([]);
      expect(firing([...first, scrape(40, { [removals(act)]: 1 })])).toEqual([]);
    },
  );

  // Break caught (the review of 6 December 2026, finding 7): a commit whose outcome is not known told as a rollback (the person on call is told the person kept an access they may already have lost), or not told at all; the severity read as a warning; an act the rule does not read; and an alert that never ends.
  it.each(IDENTITY_ACCESS_REMOVAL_ACTS)(
    'fires, as SEV-2 and as a rule of its own, for a failure of the act %s whose commit outcome is not known, and stops when none arrives for the window',
    (act) => {
      const unknown = (count: number) => ({ [removals(act, 'UNKNOWN')]: count });
      const first = [scrape(0, unknown(0)), scrape(5, unknown(1))];
      expect(firing(first)).toEqual(['identity_access_removal_outcome_unknown']);
      expect(severities(first)).toEqual(['SEV-2']);
      expect(firing([...first, scrape(15, unknown(1))])).toEqual([
        'identity_access_removal_outcome_unknown',
      ]);
      expect(firing([...first, scrape(25, unknown(1))])).toEqual([]);
    },
  );

  // Break caught: a rollback and an unknown commit that fire each other's rule, so that the words of the page ("kept the access", "may have lost it") say the other thing.
  it('tells a rollback and an unknown commit apart: each fires its own rule and not the other’s', () => {
    const rolledBack = [
      scrape(0, { [removals('STAFF_SUSPENSION')]: 0 }),
      scrape(5, { [removals('STAFF_SUSPENSION')]: 1 }),
    ];
    expect(firing(rolledBack)).toEqual(['identity_access_removal_failed']);
    const unknownCommit = [
      scrape(0, { [removals('STAFF_SUSPENSION', 'UNKNOWN')]: 0 }),
      scrape(5, { [removals('STAFF_SUSPENSION', 'UNKNOWN')]: 1 }),
    ];
    expect(firing(unknownCommit)).toEqual(['identity_access_removal_outcome_unknown']);
    const both = [
      scrape(0, {
        [removals('RIDER_OFFBOARDING')]: 0,
        [removals('BUNDLE_DECISION', 'UNKNOWN')]: 0,
      }),
      scrape(5, {
        [removals('RIDER_OFFBOARDING')]: 1,
        [removals('BUNDLE_DECISION', 'UNKNOWN')]: 1,
      }),
    ];
    expect(firing(both)).toEqual([
      'identity_access_removal_failed',
      'identity_access_removal_outcome_unknown',
    ]);
  });

  // Break caught: the refusal of a sign-in for a person's standing, which is the rule working and a person's volume, paged as a fault.
  it('has no rule on the sign-ins refused for standing, however many, and none on a refusal that is no failure', () => {
    const history = [
      scrape(0, { [standing('STAFF', 'SUSPENDED')]: 0, [standing('RIDER', 'INACTIVE')]: 0 }),
      scrape(10, { [standing('STAFF', 'SUSPENDED')]: 400, [standing('RIDER', 'INACTIVE')]: 900 }),
    ];
    expect(firing(history)).toEqual([]);
    const source = readFileSync(resolve(import.meta.dirname, 'alert-rules.ts'), 'utf8');
    expect(source).not.toContain("'identity_sign_in_refused_for_standing_total'");
  });

  // Each API instance is judged by its own counters, as every rule of this file is (the plan is one API); a quiet instance does not hide a faulty one.
  it('reads every instance of the API and fires when any one has the fault', () => {
    expect(
      firing([
        decisions(0, {}, 'api-1'),
        decisions(0, {}, 'api-2'),
        decisions(10, {}, 'api-1'),
        decisions(10, { STAFF_SUSPENSION: 5 }, 'api-2'),
      ]),
    ).toEqual(['identity_decisions_conflicting']);
  });

  // Break caught (the review of 6 December 2026, finding 7): a figure the document states for the service evaluated for each process, so that three refusals counted by one API process and two by another (five, to the officers who met them) never page.
  it('counts the stale decisions of the whole service: three on one instance and two on another are five, and two and two are not', () => {
    expect(
      firing([
        decisions(0, {}, 'api-1'),
        decisions(0, {}, 'api-2'),
        decisions(10, { RIDER_DECISION: 3 }, 'api-1'),
        decisions(10, { STAFF_SUSPENSION: 2 }, 'api-2'),
      ]),
    ).toEqual(['identity_decisions_conflicting']);
    expect(
      firing([
        decisions(0, {}, 'api-1'),
        decisions(0, {}, 'api-2'),
        decisions(10, { RIDER_DECISION: 2 }, 'api-1'),
        decisions(10, { STAFF_SUSPENSION: 2 }, 'api-2'),
      ]),
    ).toEqual([]);
  });

  it('counts an instance that has said nothing for the whole window as having counted nothing in it, and an instance that restarted from zero', () => {
    // api-2 stopped answering 25 minutes ago with three refusals counted: they are not in the last quarter of an hour of the service.
    expect(
      firing([
        decisions(0, {}, 'api-1'),
        decisions(0, {}, 'api-2'),
        decisions(5, { RIDER_DECISION: 3 }, 'api-2'),
        decisions(10, {}, 'api-1'),
        decisions(30, { STAFF_SUSPENSION: 2 }, 'api-1'),
      ]),
    ).toEqual([]);
    // api-1 restarted (its counter fell to zero and rose to three) and api-2 counted two: five.
    expect(
      firing([
        decisions(0, { RIDER_DECISION: 9 }, 'api-1'),
        decisions(0, {}, 'api-2'),
        decisions(5, { RIDER_DECISION: 3 }, 'api-1'),
        decisions(5, { STAFF_SUSPENSION: 2 }, 'api-2'),
      ]),
    ).toEqual(['identity_decisions_conflicting']);
  });

  it('are the six rules of the Identity administration row, with the runbook of section 4.3f and their severities', () => {
    const rules = ALERT_RULES.filter((rule) => rule.alert === 'Identity administration');
    expect(rules.map((rule) => [rule.id, rule.severity, rule.runbook]).toSorted()).toEqual([
      ['identity_access_removal_failed', 'SEV-2', '§4.3f'],
      ['identity_access_removal_outcome_unknown', 'SEV-2', '§4.3f'],
      ['identity_decisions_conflicting', 'SEV-3', '§4.3f'],
      ['identity_session_outlives_bundle', 'SEV-2', '§4.3f'],
      ['identity_session_outlives_standing', 'SEV-2', '§4.3f'],
      ['staff_offboarding_refused_for_successors', 'SEV-3', '§4.3f'],
    ]);
  });

  // Break caught: a figure or a severity changed in the rules and not in the document that owns it, or the other way round; and a runbook the rules point to that the document does not have.
  it('states in OBSERVABILITY_AND_RECOVERY.md the figures the rules judge, and has the runbook they point to', () => {
    const document = readFileSync(
      resolve(import.meta.dirname, '../../../../../architecture/OBSERVABILITY_AND_RECOVERY.md'),
      'utf8',
    ).replaceAll('\r', '');
    const line = (start: string): string =>
      document.split('\n').find((candidate) => candidate.startsWith(start)) ?? '';
    const table = line('| **Identity administration** *(5 December 2026)*|');
    const thresholds = line('| **Identity administration**|');
    expect(table).toContain('**five or more** decisions refused in 15 minutes');
    expect(table).toContain('**an offboarding of a bootstrap administrator refused**');
    expect(table).toContain("**an act that ends a person's access and failed operationally**");
    expect(table).toContain(
      '**known to have rolled back: the person keeps the access it was to end**',
    );
    expect(table).toContain("**its commit's outcome not known: the act may have succeeded**");
    expect(table).toContain("**the figure of five is the service's**");
    expect(table).toContain(
      '**a session that nothing ended, of a person who is not active or issued from a bundle the person no longer holds**',
    );
    expect(table).toContain('**any one is a page**');
    expect(table).toContain(
      "**A sign-in refused because the person's standing forbids it is counted and not paged**",
    );
    expect(table).toContain(
      'Severity SEV-3 for the first two conditions, SEV-2 for the third and the fourth',
    );
    expect(table).toContain('SEV-2 at any value above zero for the fifth (D-09-23)');
    expect(thresholds).toContain(
      '**five or more** decisions on riders, staff members or bundle changes refused as stale in 15 minutes',
    );
    expect(thresholds).toContain(
      '**any** offboarding of a bootstrap administrator refused for want of two qualifying successors',
    );
    expect(thresholds).toContain(
      "**any** act that ends a person's access and failed operationally in 15 minutes",
    );
    expect(thresholds).toContain(
      '**any** session that nothing ended of a person who is not active, or of a staff member under a bundle the person no longer holds, at the latest reading',
    );
    // The two SEV-3 conditions are in the SEV-3 column, and the failed act and the session that outlived its person in the SEV-2 column of the table of section 3.2.
    const columns = thresholds.split('|').map((cell) => cell.trim());
    expect(columns[2]).toContain('five or more');
    expect(columns[2]).toContain('bootstrap administrator');
    expect(columns[3]).toContain('failed operationally');
    expect(columns[3]).toContain('session that nothing ended');
    expect(document).toContain(
      '### 4.3f An identity administration act was refused as stale or failed, or a retirement was refused for want of successors',
    );
    expect(document).toContain('`identity_sign_in_refused_for_standing_total{principal,standing}`');
    expect(document).toContain('5. **A session outlived its person');
    for (const rule of ALERT_RULES.filter((each) => each.alert === 'Identity administration')) {
      expect(document, rule.id).toContain(rule.runbook.replace('§', '### '));
    }
  });
});

describe('the alert rules of the session standing check (D-09-23)', () => {
  const standing = (principal: SessionPrincipal) =>
    `identity_sessions_outliving_standing{principal="${principal}"}`;
  const BUNDLE = 'identity_sessions_outliving_bundle';
  /** One reading of the worker's two gauges, every kind of person served, at the figures given (zero otherwise). */
  const reading = (
    minutes: number,
    figures: Partial<Record<SessionPrincipal | 'bundle', number>> = {},
    instance = 'worker-1',
  ): Scrape =>
    scrape(
      minutes,
      {
        ...Object.fromEntries(
          SESSION_PRINCIPALS.map((principal) => [standing(principal), figures[principal] ?? 0]),
        ),
        [BUNDLE]: figures.bundle ?? 0,
      },
      instance,
    );

  // Break caught: a working platform paged (a rule that fires at zero), or a rule that waits for a window before it pages for a person who must not be working and can.
  it('fires nothing while every count is zero, and fires at the first reading above zero', () => {
    expect(firing([reading(0), reading(5), reading(10)])).toEqual([]);
    expect(firing([reading(0, { STAFF: 1 })])).toEqual(['identity_session_outlives_standing']);
  });

  // Break caught: a kind of person the rule does not read (a vendor's session left behind would never page), a severity read as a warning, or a standing read as a bundle.
  it.each(SESSION_PRINCIPALS)(
    'fires, as SEV-2, for a session of a %s that outlived the person’s standing, and not as a bundle',
    (principal) => {
      const history = [reading(0), reading(5, { [principal]: 1 })];
      expect(firing(history)).toEqual(['identity_session_outlives_standing']);
      expect(firingAlerts(history).map((rule) => rule.severity)).toEqual(['SEV-2']);
    },
  );

  // Break caught: the bundle not read, a severity read as a warning, or a bundle read as a standing.
  it('fires, as SEV-2, for a staff session that outlived the person’s bundle, and not as a standing', () => {
    const history = [reading(0), reading(5, { bundle: 2 })];
    expect(firing(history)).toEqual(['identity_session_outlives_bundle']);
    expect(firingAlerts(history).map((rule) => rule.severity)).toEqual(['SEV-2']);
  });

  // Break caught: a rule that keeps paging after the session was ended (one that reads the history and not the latest reading).
  it('falls quiet at the first reading that is zero again', () => {
    expect(firing([reading(0, { RIDER: 1, bundle: 1 }), reading(5)])).toEqual([]);
  });

  // Break caught: a quiet worker hiding one that found a session, or a process that serves no such gauge (the API) read as one that found something.
  it('reads every instance, fires when any one serves a figure above zero, and reads a process that serves no such gauge as nothing', () => {
    expect(firing([reading(0, {}, 'worker-1'), reading(0, { VENDOR: 1 }, 'worker-2')])).toEqual([
      'identity_session_outlives_standing',
    ]);
    expect(
      firing([
        scrape(0, { 'identity_decision_conflicts_total{act="RIDER_DECISION"}': 0 }, 'api-1'),
      ]),
    ).toEqual([]);
  });

  // Break caught: a rule reading a gauge the catalogue does not define, which a renamed series would leave silent for ever.
  it('reads the two gauges the catalogue defines', () => {
    const source = readFileSync(resolve(import.meta.dirname, 'alert-rules.ts'), 'utf8');
    for (const name of [
      'identity_sessions_outliving_standing',
      'identity_sessions_outliving_bundle',
    ] as const) {
      expect(source, name).toContain(`'${name}'`);
      expect(METRIC_DEFINITIONS[name].kind, name).toBe('gauge');
    }
  });
});

describe('the alert rules of the day-end lane (SLICE-002; the owner’s decision of 16 December 2026: two missed checks or three failed checks in a row)', () => {
  const runs = (outcome: string) => `delivery_day_end_runs_total{outcome="${outcome}"}`;
  const RUN_FAILURES = 'delivery_day_end_run_failures_total';
  const UNJUDGED = 'delivery_day_end_unjudged_hubs';
  /** Scrapes every five minutes of a worker that serves its gauges; the lane's counters as given at each quarter hour. The backstop's runs grow, so that only the day-end rules speak. */
  const lane = (checks: readonly ('ok' | 'raised' | 'left' | 'none')[]): Scrape[] => {
    let checked = 0;
    let failed = 0;
    let left = 0;
    return checks.flatMap((check, quarter) => {
      if (check === 'ok') checked += 1;
      if (check === 'raised') failed += 1;
      if (check === 'left') {
        checked += 1;
        left += 1;
      }
      return [0, 5, 10].map((minute) =>
        scrape(quarter * 15 + minute, {
          [AGE]: 0,
          'pickup_backstop_runs_total{outcome="CHECKED"}': quarter * 15 + minute,
          [runs('CHECKED')]: checked,
          [runs('FAILED')]: failed,
          [RUN_FAILURES]: left,
        }),
      );
    });
  };

  it('fires nothing while every check completes', () => {
    expect(firing(lane(['ok', 'ok', 'ok', 'ok', 'ok']))).toEqual([]);
  });

  // Break caught: a lane that stopped looking read as healthy, or told before a second check is missed.
  it('fires once two checks were missed, and falls quiet when the lane checks again', () => {
    expect(firing(lane(['ok', 'ok', 'none']))).toEqual([]);
    expect(firing(lane(['ok', 'ok', 'none', 'none']))).toEqual(['delivery_day_end_checks_missed']);
    expect(firingAlerts(lane(['ok', 'ok', 'none', 'none'])).map((rule) => rule.severity)).toEqual([
      'SEV-2',
    ]);
    expect(firing(lane(['ok', 'ok', 'none', 'none', 'ok']))).toEqual([]);
  });

  // Break caught: two failures taken as three, a failure broken by a success counted on, a check that left a run unexpired read as a success, or a recovery that keeps paging.
  it('fires on three failed checks in a row, a check that left a run unexpired among them, and recovers on a clean one', () => {
    expect(firing(lane(['ok', 'raised', 'raised']))).toEqual([]);
    expect(firing(lane(['ok', 'raised', 'raised', 'ok', 'raised', 'raised']))).toEqual([]);
    expect(firing(lane(['ok', 'raised', 'left', 'raised']))).toEqual([
      'delivery_day_end_checks_failing',
    ]);
    expect(firing(lane(['ok', 'raised', 'raised', 'raised', 'ok']))).toEqual([]);
  });

  // Break caught: one outage paged twice: a lane that failed and then stopped is told once, as stopped.
  it('tells one outage once: a lane that failed and then stopped is told as missed alone', () => {
    expect(firing(lane(['ok', 'raised', 'raised', 'raised', 'none', 'none']))).toEqual([
      'delivery_day_end_checks_missed',
    ]);
  });

  // Break caught: a hub whose end of day is missing or unusable left silent, or paged while the figure is zero or not yet served.
  it('fires as SEV-3 for a hub the lane cannot judge, and not otherwise', () => {
    expect(firing([scrape(0, { [UNJUDGED]: 1 })])).toEqual(['delivery_day_end_hub_unjudged']);
    expect(firing([scrape(0, { [UNJUDGED]: 0 })])).toEqual([]);
    expect(firing([scrape(0, {})])).toEqual([]);
  });

  // Break caught: a rule reading a series the catalogue does not define, or a figure the document no longer states.
  it('reads the catalogue’s series and states its figures in OBSERVABILITY_AND_RECOVERY.md', () => {
    for (const name of [
      'delivery_day_end_runs_total',
      'delivery_day_end_run_failures_total',
      'delivery_day_end_unjudged_hubs',
    ] as const) {
      expect(METRIC_DEFINITIONS[name], name).toBeDefined();
    }
    const document = readFileSync(
      resolve(import.meta.dirname, '../../../../../architecture/OBSERVABILITY_AND_RECOVERY.md'),
      'utf8',
    );
    expect(document).toContain('| **Delivery day end** *(16 December 2026)*|');
    expect(document).toContain('**two checks missed**');
    expect(document).toContain('**three failed checks in a row**');
    expect(document).toContain('5. **Day-end lane missed or failing**');
  });
});

describe('the alert rules of the delivery day (SLICE-002, Batch 12, Part E; every figure and severity provisional)', () => {
  const approvals = (result: string) => `delivery_run_approvals_total{result="${result}"}`;
  const receipts = (method: string, result: string) =>
    `delivery_run_receipts_total{method="${method}",result="${result}"}`;
  const ASSISTED =
    'delivery_run_assisted_receipts_total{confirmation="PHONE_CALL",reason="CONNECTIVITY_LOSS"}';
  const reported = (kind: string, stage: string) =>
    `delivery_load_discrepancies_reported_total{kind="${kind}",stage="${stage}"}`;
  const recalls = (event: string) => `delivery_run_recalls_total{event="${event}"}`;
  const notices = (notice: string, stage: string, channel = 'SMS') =>
    `delivery_notices_total{channel="${channel}",notice="${notice}",stage="${stage}"}`;
  const withheld = (notice: string, reason: string) =>
    `delivery_notices_withheld_total{notice="${notice}",reason="${reason}"}`;
  const unjudged = (cause: string) => `delivery_recipient_texts_unjudged{cause="${cause}"}`;
  const parts = (part: string, outcome: string) =>
    `delivery_day_end_parts_total{outcome="${outcome}",part="${part}"}`;
  /** A history of one series that grows from `from` to `to` over `minutes`, read every five minutes, by an API process. */
  const grown = (
    minutes: number,
    series: string,
    from: number,
    to: number,
    instance = 'api-1',
  ): Scrape[] =>
    Array.from({ length: minutes / 5 + 1 }, (_, step) =>
      scrape(step * 5, { [series]: from + ((to - from) * step) / (minutes / 5) }, instance),
    );

  const RULES = [
    ['delivery_approvals_refused_repeatedly', 'Delivery loads', 'SEV-3'],
    ['delivery_assisted_receipts_repeated', 'Delivery loads', 'SEV-3'],
    ['delivery_day_end_part_stalled', 'Delivery day end', 'SEV-3'],
    ['delivery_load_discrepancy_reported', 'Delivery loads', 'SEV-3'],
    ['delivery_morning_text_failed', 'Delivery notices', 'SEV-3'],
    ['delivery_morning_text_withheld_for_amount', 'Delivery notices', 'SEV-3'],
    ['delivery_notice_outcome_uncertain', 'Delivery notices', 'SEV-3'],
    ['delivery_notices_failed_repeatedly', 'Delivery notices', 'SEV-3'],
    ['delivery_receipt_refused', 'Delivery loads', 'SEV-3'],
    ['delivery_recall_opened', 'Delivery loads', 'SEV-3'],
    ['delivery_recall_parcel_unrecovered', 'Delivery loads', 'SEV-2'],
    ['delivery_recipient_texts_hub_unjudged', 'Delivery notices', 'SEV-3'],
  ] as const;

  // Break caught: a rule of the delivery day without its mark (a launch default read as the owner's figure), a mark on a rule the owner has settled, or a severity or runbook other than the one the document states.
  it('are the twelve provisional rules, each with its row, its severity and the runbook of section 4.3g, and no other rule is marked provisional', () => {
    const mine = ALERT_RULES.filter((rule) => RULES.some(([id]) => id === rule.id));
    expect(mine.map((rule) => [rule.id, rule.alert, rule.severity]).toSorted()).toEqual(
      RULES.map(([id, alert, severity]) => [id, alert, severity]).toSorted(),
    );
    for (const rule of mine) {
      expect(rule.runbook, rule.id).toBe('§4.3g');
      expect(rule.provisional, rule.id).toBe(true);
    }
    expect(
      ALERT_RULES.filter((rule) => rule.provisional === true)
        .map((rule) => rule.id)
        .toSorted(),
    ).toEqual(RULES.map(([id]) => id).toSorted());
  });

  it('fire nothing on a quiet history', () => {
    expect(
      firing([
        scrape(0, { [approvals('APPROVED')]: 3, [receipts('RIDER', 'RECEIVED')]: 2 }, 'api-1'),
        scrape(15, { [approvals('APPROVED')]: 9, [receipts('RIDER', 'RECEIVED')]: 8 }, 'api-1'),
        scrape(15, { [notices('MORNING_TEXT', 'SENT')]: 40 }, 'worker-1'),
      ]),
    ).toEqual([]);
  });

  describe('the approval of a load', () => {
    // Break caught: a refusal alerted at the first one (two officers who meet one blocker are the rule working), or never.
    it('fires at five refusals in 15 minutes of the whole service, and not at four or over a longer time', () => {
      expect(firing(grown(15, approvals('REFUSED'), 0, 5))).toEqual([
        'delivery_approvals_refused_repeatedly',
      ]);
      expect(firing(grown(15, approvals('REFUSED'), 0, 4))).toEqual([]);
      expect(firing(grown(30, approvals('REFUSED'), 0, 5))).toEqual([]);
      // The figure is the service's: three counted by one process and two by another are five.
      expect(
        firing([
          scrape(0, { [approvals('REFUSED')]: 0 }, 'api-1'),
          scrape(15, { [approvals('REFUSED')]: 3 }, 'api-1'),
          scrape(0, { [approvals('REFUSED')]: 0 }, 'api-2'),
          scrape(15, { [approvals('REFUSED')]: 2 }, 'api-2'),
        ]),
      ).toEqual(['delivery_approvals_refused_repeatedly']);
    });

    // Break caught: an approval or a withdrawal read as a refusal.
    it('does not fire for approvals made or withdrawn', () => {
      expect(
        firing([
          scrape(0, { [approvals('APPROVED')]: 0, [approvals('WITHDRAWN')]: 0 }),
          scrape(15, { [approvals('APPROVED')]: 20, [approvals('WITHDRAWN')]: 9 }),
        ]),
      ).toEqual([]);
    });
  });

  describe('the receipt of a load', () => {
    // Break caught: a refused receipt (the approval ended, the rider holding a load nobody approved) that pages no one, or a receipt made that pages.
    it('fires at the first receipt refused, by the rider or an officer, and not for one received', () => {
      expect(firing(grown(15, receipts('RIDER', 'REFUSED'), 0, 1))).toEqual([
        'delivery_receipt_refused',
      ]);
      expect(firing(grown(15, receipts('OPS_ASSISTED', 'REFUSED'), 0, 1))).toEqual([
        'delivery_receipt_refused',
      ]);
      expect(firing(grown(15, receipts('RIDER', 'RECEIVED'), 0, 30))).toEqual([]);
    });

    // Break caught: an exception path alerted at its first use, or a rate of it never told.
    it('fires at three assisted receipts in an hour, and not at two or over a longer time', () => {
      expect(firing(grown(60, ASSISTED, 0, 3))).toEqual(['delivery_assisted_receipts_repeated']);
      expect(firing(grown(60, ASSISTED, 0, 2))).toEqual([]);
      expect(firing(grown(120, ASSISTED, 0, 3))).toEqual([]);
    });
  });

  describe('the reports against a load and its recall', () => {
    // Break caught: unreconciled work that nobody is told of: a report of any kind, before or after the receipt.
    it('fires at the first report against a load, whatever it found and whenever it was made', () => {
      for (const [kind, stage] of [
        ['MISSING', 'BEFORE_RECEIPT'],
        ['DAMAGED', 'AFTER_RECEIPT'],
        ['UNEXPECTED', 'BEFORE_RECEIPT'],
        ['OTHER', 'AFTER_RECEIPT'],
      ] as const) {
        expect(firing(grown(15, reported(kind, stage), 0, 1)), `${kind} ${stage}`).toEqual([
          'delivery_load_discrepancy_reported',
        ]);
      }
      expect(
        firing(grown(15, 'delivery_load_discrepancies_resolved_total{resolution="NOTED"}', 0, 4)),
      ).toEqual([]);
    });

    // Break caught: a recall opened told as a parcel unrecovered (a SEV-2 for an ordinary recall), or a gap or a parcel held that is not told as SEV-2.
    it('tells a recall opened as SEV-3 and a gap or a parcel held as not recovered as SEV-2', () => {
      const opened = grown(15, recalls('OPENED'), 0, 1);
      expect(firing(opened)).toEqual(['delivery_recall_opened']);
      for (const event of ['ESCALATED', 'HELD_AS_NOT_RECOVERED']) {
        const history = grown(15, recalls(event), 0, 1);
        expect(firing(history), event).toEqual(['delivery_recall_parcel_unrecovered']);
        expect(firingAlerts(history).map((rule) => rule.severity)).toEqual(['SEV-2']);
      }
      expect(firing(grown(15, recalls('COMPLETED'), 0, 3))).toEqual([]);
    });
  });

  describe('the notices of the delivery day', () => {
    // Break caught: a volume-free tripwire that waits for twenty attempts (a hub's notices never make them), or fires on one failure of a kind that is not the mandatory text.
    it('fires at three notices failed in 15 minutes, of any notice and channel, and not at two', () => {
      expect(
        firing([
          scrape(0, {}, 'worker-1'),
          scrape(
            15,
            {
              [notices('REMINDER_VENDOR', 'FAILED')]: 1,
              [notices('ISSUE_SENDER', 'FAILED')]: 1,
              [notices('PARCEL_HELD', 'FAILED', 'FEED')]: 1,
            },
            'worker-1',
          ),
        ]),
      ).toEqual(['delivery_notices_failed_repeatedly']);
      expect(
        firing([
          scrape(0, {}, 'worker-1'),
          scrape(
            15,
            { [notices('REMINDER_VENDOR', 'FAILED')]: 1, [notices('ISSUE_SENDER', 'FAILED')]: 1 },
            'worker-1',
          ),
        ]),
      ).toEqual([]);
    });

    // Break caught: the mandatory text that fails unseen, or the queued, sent and delivered stages read as failures.
    it('fires at the first delivery-morning text failed, and not for one queued, sent or delivered', () => {
      expect(firing(grown(15, notices('MORNING_TEXT', 'FAILED'), 0, 1, 'worker-1'))).toEqual([
        'delivery_morning_text_failed',
      ]);
      for (const stage of ['DECIDED', 'QUEUED', 'SENT', 'DELIVERED', 'NOT_DELIVERED']) {
        expect(firing(grown(15, notices('MORNING_TEXT', stage), 0, 9, 'worker-1')), stage).toEqual(
          [],
        );
      }
    });

    // Break caught: a text withheld for its amount that is not told, or any other reason (a switch, an overtaken text) told as it.
    it('fires at a morning text withheld for its amount, and not for another reason or another notice', () => {
      expect(
        firing(grown(15, withheld('MORNING_TEXT', 'AMOUNT_UNRESOLVED'), 0, 1, 'worker-1')),
      ).toEqual(['delivery_morning_text_withheld_for_amount']);
      expect(firing(grown(15, withheld('MORNING_TEXT', 'OVERTAKEN'), 0, 5, 'worker-1'))).toEqual(
        [],
      );
      expect(
        firing(grown(15, withheld('REMINDER_SENDER', 'AMOUNT_UNRESOLVED'), 0, 5, 'worker-1')),
      ).toEqual([]);
    });

    // Break caught: a text whose outcome is unknown that no one is told of (and so is repeated blind), or any send told as unknown.
    it('fires at the first text of unknown outcome, and not for a send that was accepted, retried or refused', () => {
      expect(
        firing(grown(15, 'notification_sends_total{result="UNCERTAIN"}', 0, 1, 'worker-1')),
      ).toEqual(['delivery_notice_outcome_uncertain']);
      for (const result of ['SENT', 'RETRY', 'REJECTED']) {
        expect(
          firing(grown(15, `notification_sends_total{result="${result}"}`, 0, 2, 'worker-1')),
          result,
        ).not.toContain('delivery_notice_outcome_uncertain');
      }
    });

    // Break caught: a hub that sends no morning text left silent, a zone with no heads-up value (the normal state until the owner sets one) paged, or a lane that has not looked read as one that found nothing.
    it('fires while a hub sends no morning text, and falls quiet at the first reading that is clear', () => {
      expect(firing([scrape(0, { [unjudged('HUB_NOT_SET')]: 1 }, 'worker-1')])).toEqual([
        'delivery_recipient_texts_hub_unjudged',
      ]);
      expect(firing([scrape(0, { [unjudged('HUB_UNUSABLE')]: 2 }, 'worker-1')])).toEqual([
        'delivery_recipient_texts_hub_unjudged',
      ]);
      expect(
        firing([
          scrape(0, { [unjudged('HUB_NOT_SET')]: 1 }, 'worker-1'),
          scrape(5, { [unjudged('HUB_NOT_SET')]: 0 }, 'worker-1'),
        ]),
      ).toEqual([]);
      expect(firing([scrape(0, { [unjudged('ZONE_NOT_SET')]: 4 }, 'worker-1')])).toEqual([]);
      expect(firing([scrape(0, {}, 'worker-1')])).toEqual([]);
    });
  });

  describe('a part of the day-end lane', () => {
    const CHECKED = 'delivery_day_end_runs_total{outcome="CHECKED"}';
    /** A worker that is alive (it serves its gauge) and checks every five minutes, its parts' counters as given at each reading. The backstop's runs grow, so that only the day-end rules speak. */
    const lane = (
      minutes: number,
      counters: (minute: number) => Record<string, number>,
      checks = true,
    ): Scrape[] =>
      Array.from({ length: minutes / 5 + 1 }, (_, step) =>
        scrape(step * 5, {
          [AGE]: 0,
          'pickup_backstop_runs_total{outcome="CHECKED"}': step * 5,
          [CHECKED]: checks ? step : 0,
          ...counters(step * 5),
        }),
      );

    // Break caught: a part that is starved or raising for half an hour while the lane checks, left unseen (the whole check cannot say which part), or paged sooner than half an hour.
    it('fires when a part completed no run in 30 minutes while it was starved of time or raised', () => {
      const starved = (minute: number) => ({
        [parts('NOTICES', 'DONE')]: minute,
        [parts('DRAFTS', 'DONE')]: minute,
        [parts('CLOCK', 'DONE')]: 0,
        [parts('CLOCK', 'NO_TIME')]: minute,
      });
      expect(firing(lane(45, starved))).toEqual(['delivery_day_end_part_stalled']);
      expect(firing(lane(25, starved))).toEqual([]);
      const raising = (minute: number) => ({
        [parts('NOTICES', 'DONE')]: 0,
        [parts('NOTICES', 'FAILED')]: minute,
        [parts('DRAFTS', 'DONE')]: minute,
        [parts('CLOCK', 'DONE')]: minute,
      });
      expect(firing(lane(45, raising))).toEqual(['delivery_day_end_part_stalled']);
    });

    // Break caught: a part that ran once in the half hour told as stalled, a part whose place another worker holds (a second worker is no fault) told as one, or a healthy lane told.
    it('does not fire for a part that completed a run in the half hour, one another worker holds, or a healthy lane', () => {
      const healthy = (minute: number) => ({
        [parts('NOTICES', 'DONE')]: minute / 5,
        [parts('DRAFTS', 'DONE')]: minute / 5,
        [parts('CLOCK', 'DONE')]: minute / 5,
      });
      expect(firing(lane(45, healthy))).toEqual([]);
      // Starved for most of the half hour and done once: it ran.
      const once = (minute: number) => ({
        [parts('CLOCK', 'DONE')]: minute >= 30 ? 1 : 0,
        [parts('CLOCK', 'NO_TIME')]: minute,
      });
      expect(firing(lane(45, once))).toEqual([]);
      const busy = (minute: number) => ({ [parts('CLOCK', 'BUSY')]: minute });
      expect(firing(lane(45, busy))).toEqual([]);
    });

    // Break caught: one outage told twice, a lane that stopped altogether told as a part that stalled as well as a lane that missed its checks.
    it('is not told for a lane that stopped altogether, which is the missed checks alone', () => {
      const stopped = (minute: number) => ({ [parts('CLOCK', 'NO_TIME')]: minute > 0 ? 1 : 0 });
      expect(firing(lane(45, stopped, false))).toEqual(['delivery_day_end_checks_missed']);
    });
  });

  // Break caught: a rule reading a series the catalogue does not define (a renamed series would leave the rule silent for ever), or a label value the catalogue does not allow.
  it('read the catalogue’s series, and label values the catalogue allows', () => {
    const source = readFileSync(resolve(import.meta.dirname, 'alert-rules.ts'), 'utf8');
    for (const name of [
      'delivery_run_approvals_total',
      'delivery_run_receipts_total',
      'delivery_run_assisted_receipts_total',
      'delivery_load_discrepancies_reported_total',
      'delivery_run_recalls_total',
      'delivery_notices_total',
      'delivery_notices_withheld_total',
      'delivery_day_end_parts_total',
      'notification_sends_total',
    ] as const) {
      expect(source, name).toContain(`'${name}'`);
      expect(METRIC_DEFINITIONS[name].kind, name).toBe('counter');
    }
    expect(source).toContain("'delivery_recipient_texts_unjudged'");
    expect(METRIC_DEFINITIONS.delivery_recipient_texts_unjudged.kind).toBe('gauge');
    expect(METRIC_DEFINITIONS.delivery_run_approvals_total.labels.result).toContain('REFUSED');
    expect(METRIC_DEFINITIONS.delivery_run_receipts_total.labels.result).toContain('REFUSED');
    expect(METRIC_DEFINITIONS.delivery_run_recalls_total.labels.event).toEqual(
      expect.arrayContaining(['OPENED', 'ESCALATED', 'HELD_AS_NOT_RECOVERED']),
    );
    expect(METRIC_DEFINITIONS.delivery_notices_total.labels.notice).toContain('MORNING_TEXT');
    expect(METRIC_DEFINITIONS.delivery_notices_total.labels.stage).toContain('FAILED');
    expect(METRIC_DEFINITIONS.delivery_notices_withheld_total.labels.reason).toContain(
      'AMOUNT_UNRESOLVED',
    );
    expect(METRIC_DEFINITIONS.delivery_day_end_parts_total.labels.outcome).toEqual(
      expect.arrayContaining(['DONE', 'NO_TIME', 'FAILED']),
    );
    expect(METRIC_DEFINITIONS.notification_sends_total.labels.result).toContain('UNCERTAIN');
    expect(METRIC_DEFINITIONS.delivery_recipient_texts_unjudged.labels.cause).toEqual(
      expect.arrayContaining(['HUB_NOT_SET', 'HUB_UNUSABLE', 'ZONE_NOT_SET']),
    );
  });

  // Break caught: a figure or a severity changed in the rules and not in the document that owns it, or the other way round; a row that does not say it is provisional; and a runbook the rules point to that the document does not have.
  it('states in OBSERVABILITY_AND_RECOVERY.md the figures the rules judge, marks them provisional, and has the runbook they point to', () => {
    const document = readFileSync(
      resolve(import.meta.dirname, '../../../../../architecture/OBSERVABILITY_AND_RECOVERY.md'),
      'utf8',
    );
    const row = (domain: string): string =>
      document.split('\n').find((line) => line.startsWith(`| **${domain}**`)) ?? '';
    expect(document).toContain('| **Delivery loads** *(21 December 2026)*|');
    expect(document).toContain('| **Delivery notices** *(21 December 2026)*|');
    expect(document).toContain('### 4.3g The delivery day');
    for (const alert of ['Delivery loads', 'Delivery notices']) {
      expect(row(alert), alert).toContain('provisional');
    }
    const loads = row('Delivery loads');
    expect(loads).toContain('**five or more** approvals refused in 15 minutes');
    expect(loads).toContain('**a receipt refused**');
    expect(loads).toContain('**three or more assisted receipts** in an hour');
    expect(loads).toContain('**a report against a load**');
    expect(loads).toContain('**a recall opened**');
    expect(loads).toContain(
      'at SEV-2, **a recall that recorded a gap for Senior Ops or held a parcel as not recovered**',
    );
    const notices = row('Delivery notices');
    expect(notices).toContain('**three or more** failed in 15 minutes');
    expect(notices).toContain("**a recipient's delivery-morning text failed**");
    expect(notices).toContain('**a morning text withheld**');
    expect(notices).toContain('**a text that is never sent twice with an unknown outcome**');
    expect(notices).toContain('**a hub that sends no morning text**');
    expect(row('Delivery day end')).toContain(
      "**A part of the lane** (the recipient's texts, the drafts, the holding clock) **that completed no run in 30 minutes while it was starved of time or failing**",
    );
    // The thresholds table (3.2) states each figure too, and marks the two new rows provisional.
    const thresholds = document
      .split('\n')
      .filter(
        (line) =>
          line.startsWith('| **Delivery loads** *(provisional)*|') ||
          line.startsWith('| **Delivery notices** *(provisional)*|'),
      );
    expect(thresholds).toHaveLength(2);
    expect(thresholds.join('\n')).toContain('**five or more** approvals refused in 15 minutes');
    expect(thresholds.join('\n')).toContain('**three or more** notices failed in 15 minutes');
    expect(document).toContain(
      'a part of the lane that completed no run in 30 minutes while starved of time or failing',
    );
    // A threshold is marked in the code too: a comment that says PROVISIONAL stands beside each rule's figure.
    const source = readFileSync(resolve(import.meta.dirname, 'alert-rules.ts'), 'utf8');
    for (const [id] of RULES) {
      const at = source.indexOf(`id: '${id}'`);
      expect(at, id).toBeGreaterThan(0);
      expect(source.slice(at, at + 900), id).toContain('PROVISIONAL');
    }
  });
});
