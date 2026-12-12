import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { after, describe, it } from 'node:test';

import { stringify } from 'yaml';

import { findPinProblems, readPinInputs, type PinInputs } from './workspace-pins.ts';

type Step = Record<string, unknown>;

const SHA = '0123456789abcdef0123456789abcdef01234567';
const CHECKOUT: Step = { uses: `actions/checkout@${SHA}` };
const PNPM_SETUP: Step = { uses: `pnpm/action-setup@${SHA}` };
const NODE_SETUP: Step = {
  uses: `actions/setup-node@${SHA}`,
  with: { 'node-version-file': '.node-version', cache: 'pnpm' },
};
const FROZEN_INSTALL: Step = { run: 'pnpm install --frozen-lockfile' };
const JAVA_SETUP: Step = {
  uses: `actions/setup-java@${SHA}`,
  with: { distribution: 'temurin', 'java-version-file': '.java-version' },
};

const isJavaSetup = (step: Step): boolean =>
  typeof step.uses === 'string' && step.uses.startsWith('actions/setup-java@');

/** A workflow of one job with these steps, and the JDK setup the verifier's job has unless one of the steps is a JDK setup already. */
function workflowOf(...steps: Step[]): string {
  const all = steps.some(isJavaSetup) ? steps : [...steps, JAVA_SETUP];
  return stringify({ name: 'CI', jobs: { checks: { 'runs-on': 'ubuntu-24.04', steps: all } } });
}

/** The same without the JDK setup that `workflowOf` adds. */
function workflowExactly(...steps: Step[]): string {
  return stringify({ name: 'CI', jobs: { checks: { 'runs-on': 'ubuntu-24.04', steps } } });
}

const GOOD_PACKAGE_JSON = { packageManager: 'pnpm@11.1.3', engines: { node: '^24.15.0' } };

const GOOD: PinInputs = {
  nodeVersionFile: '24.15.0\n',
  javaVersionFile: '21.0.12\n',
  packageJson: GOOD_PACKAGE_JSON,
  ciWorkflow: workflowOf(CHECKOUT, PNPM_SETUP, NODE_SETUP, FROZEN_INSTALL),
};

/** Problem codes reported for the consistent fixture with some inputs replaced. */
function codesFor(overrides: Partial<PinInputs>): string[] {
  return findPinProblems({ ...GOOD, ...overrides }).map((problem) => problem.code);
}

describe('Node.js pin', () => {
  it('accepts a consistent set of pins', () => {
    assert.deepEqual(findPinProblems(GOOD), []);
  });

  // Break caught: .node-version loosened to a floating spec, so local and CI Node drift apart.
  for (const floating of ['24', '24.15', 'lts/*', 'v24.15.0', '']) {
    it(`rejects non-exact .node-version ${JSON.stringify(floating)}`, () => {
      assert.deepEqual(codesFor({ nodeVersionFile: `${floating}\n` }), ['NODE_VERSION_FORMAT']);
    });
  }

  // Break caught: .node-version moved outside the range package.json declares (and pnpm enforces).
  const rangeCases: [version: string, accepted: boolean][] = [
    ['24.15.0', true], // exactly the floor
    ['24.15.1', true],
    ['24.21.0', true], // later minor of the same major
    ['24.14.9', false], // just below the floor
    ['23.99.0', false], // previous major
    ['25.0.0', false], // next major is excluded by ^24
  ];
  for (const [version, accepted] of rangeCases) {
    it(`${accepted ? 'accepts' : 'rejects'} .node-version ${version} against engines.node ^24.15.0`, () => {
      assert.deepEqual(
        codesFor({ nodeVersionFile: version }),
        accepted ? [] : ['NODE_OUTSIDE_ENGINES'],
      );
    });
  }

  // Break caught: an engines.node loose enough to accept anything, silently skipping the comparison.
  const unevaluable: [label: string, engines: unknown][] = [
    ['missing engines', undefined],
    ['engines without node', {}],
    ['a lower bound only', { node: '>=24.15.0' }],
    ['a wildcard', { node: '*' }],
    ['a bare major', { node: '24' }],
    ['a non-string value', { node: 24 }],
  ];
  for (const [label, engines] of unevaluable) {
    it(`fails closed on ${label}`, () => {
      assert.deepEqual(codesFor({ packageJson: { ...GOOD_PACKAGE_JSON, engines } }), [
        'ENGINES_NODE_FORMAT',
      ]);
    });
  }
});

describe('package manager pin', () => {
  // Break caught: packageManager loosened to a range or tag, so local pnpm and CI pnpm diverge,
  // or switched to a manager the lockfile and scripts do not support.
  for (const accepted of ['pnpm@11.1.3', 'pnpm@11.1.3+sha512.0a1b2c3d']) {
    it(`accepts packageManager ${accepted}`, () => {
      const packageJson = { ...GOOD_PACKAGE_JSON, packageManager: accepted };
      assert.deepEqual(codesFor({ packageJson }), []);
    });
  }

  // The rest are exact versions with something after them (a pre-release, a second hash, a command, a line break):
  // a pattern that stops matching at the end of the version would accept every one of them.
  const withTrailingText = [
    'pnpm@11.1.3-beta.1',
    'pnpm@11.1.3.4',
    'pnpm@11.1.3 ',
    'pnpm@11.1.3\n',
    'pnpm@11.1.3\nnpm@10.9.2',
    'pnpm@11.1.3; latest',
    'pnpm@11.1.3+sha512.0a1b2c3d garbage',
    'pnpm@11.1.3+sha512.0a1b2c3dXYZ',
    'xpnpm@11.1.3',
  ];
  for (const rejected of [
    'pnpm@11',
    'pnpm@^11.1.3',
    'pnpm@latest',
    'npm@10.9.2',
    'pnpm',
    '',
    ...withTrailingText,
  ]) {
    it(`rejects packageManager ${JSON.stringify(rejected)}`, () => {
      const packageJson = { ...GOOD_PACKAGE_JSON, packageManager: rejected };
      assert.deepEqual(codesFor({ packageJson }), ['PACKAGE_MANAGER_FORMAT']);
    });
  }

  it('rejects a missing packageManager', () => {
    const packageJson = { engines: GOOD_PACKAGE_JSON.engines };
    assert.deepEqual(codesFor({ packageJson }), ['PACKAGE_MANAGER_FORMAT']);
  });

  it('rejects a non-string packageManager', () => {
    const packageJson = { ...GOOD_PACKAGE_JSON, packageManager: 11 };
    assert.deepEqual(codesFor({ packageJson }), ['PACKAGE_MANAGER_FORMAT']);
  });
});

describe('JDK pin', () => {
  // Break caught: .java-version loosened to a floating spec, so the JDK of CI and the JDK of a developer drift apart (the device-key vectors
  // are regenerated on this JDK, and its security API is what the Rider app is held to).
  for (const floating of [
    '21',
    '21.0',
    'lts',
    'temurin-21',
    '21.0.12+8',
    '21.0.12.1',
    'v21.0.12',
    '^21.0.12',
    '',
  ]) {
    it(`rejects non-exact .java-version ${JSON.stringify(floating)}`, () => {
      assert.deepEqual(codesFor({ javaVersionFile: `${floating}\n` }), ['JAVA_VERSION_FORMAT']);
    });
  }

  it('accepts an exact version, with or without a final newline', () => {
    assert.deepEqual(codesFor({ javaVersionFile: '21.0.12\n' }), []);
    assert.deepEqual(codesFor({ javaVersionFile: '25.0.1' }), []);
  });
});

describe('CI JDK setup', () => {
  const steps = [CHECKOUT, PNPM_SETUP, NODE_SETUP, FROZEN_INSTALL];

  // Break caught: the verifier's job builds with whatever JDK the runner image carries, or one that CI alone names.
  const drifted: [label: string, inputs: Record<string, unknown>][] = [
    ['a hard-coded java-version', { distribution: 'temurin', 'java-version': '21' }],
    [
      'a different version file',
      { distribution: 'temurin', 'java-version-file': '.tool-versions' },
    ],
    [
      'java-version beside the version file',
      { distribution: 'temurin', 'java-version-file': '.java-version', 'java-version': '17' },
    ],
    ['another distribution', { distribution: 'zulu', 'java-version-file': '.java-version' }],
    ['no distribution', { 'java-version-file': '.java-version' }],
    ['no version input at all', { distribution: 'temurin' }],
  ];
  for (const [label, inputs] of drifted) {
    it(`rejects setup-java with ${label}`, () => {
      const step = { ...JAVA_SETUP, with: inputs };
      assert.deepEqual(codesFor({ ciWorkflow: workflowOf(...steps, step) }), ['CI_JAVA_PIN']);
    });
  }

  it('rejects a workflow without a setup-java step', () => {
    assert.deepEqual(codesFor({ ciWorkflow: workflowExactly(...steps) }), ['CI_JAVA_PIN']);
  });

  // Break caught: a second job added later with its own JDK.
  it('rejects when only one of several setup-java steps drifts', () => {
    const step = { ...JAVA_SETUP, with: { distribution: 'temurin', 'java-version': '21' } };
    assert.deepEqual(codesFor({ ciWorkflow: workflowOf(...steps, JAVA_SETUP, step) }), [
      'CI_JAVA_PIN',
    ]);
  });

  it('requires the action to be pinned to a commit like every other', () => {
    const floating = { ...JAVA_SETUP, uses: 'actions/setup-java@v6' };
    assert.deepEqual(codesFor({ ciWorkflow: workflowOf(...steps, floating) }), [
      'CI_ACTION_UNPINNED',
    ]);
  });
});

describe('CI workflow pins', () => {
  /** Codes reported when CI consists of exactly these steps. */
  function codesForSteps(...steps: Step[]): string[] {
    return codesFor({ ciWorkflow: workflowOf(...steps) });
  }

  // Break caught: CI hard-codes or ignores the Node version instead of reading .node-version.
  const driftedNodeSetups: [label: string, inputs: Record<string, unknown>][] = [
    ['a hard-coded node-version', { 'node-version': '22', cache: 'pnpm' }],
    ['a different version file', { 'node-version-file': '.nvmrc', cache: 'pnpm' }],
    [
      'node-version beside the version file',
      { 'node-version-file': '.node-version', 'node-version': '22' },
    ],
    ['no version input at all', { cache: 'pnpm' }],
  ];
  for (const [label, inputs] of driftedNodeSetups) {
    it(`rejects setup-node with ${label}`, () => {
      const drifted = { ...NODE_SETUP, with: inputs };
      assert.deepEqual(codesForSteps(CHECKOUT, PNPM_SETUP, drifted, FROZEN_INSTALL), [
        'CI_NODE_PIN',
      ]);
    });
  }

  it('rejects a workflow without a setup-node step', () => {
    assert.deepEqual(codesForSteps(CHECKOUT, PNPM_SETUP, FROZEN_INSTALL), ['CI_NODE_PIN']);
  });

  // Break caught: a second job added later with its own hard-coded Node version.
  it('rejects when only one of several setup-node steps drifts', () => {
    const drifted = { ...NODE_SETUP, with: { 'node-version': '22' } };
    assert.deepEqual(codesForSteps(CHECKOUT, PNPM_SETUP, NODE_SETUP, drifted, FROZEN_INSTALL), [
      'CI_NODE_PIN',
    ]);
  });

  // Break caught: CI pins its own pnpm instead of using package.json packageManager.
  it('rejects a hard-coded pnpm version', () => {
    const hardCoded = { ...PNPM_SETUP, with: { version: 10 } };
    assert.deepEqual(codesForSteps(CHECKOUT, hardCoded, NODE_SETUP, FROZEN_INSTALL), [
      'CI_PNPM_PIN',
    ]);
  });

  it('rejects a workflow without a pnpm setup step', () => {
    assert.deepEqual(codesForSteps(CHECKOUT, NODE_SETUP, FROZEN_INSTALL), ['CI_PNPM_PIN']);
  });

  // Break caught: CI installs without the frozen lockfile, so it can resolve different versions.
  for (const run of ['pnpm install', 'pnpm install --no-frozen-lockfile', 'pnpm run build']) {
    it(`rejects ${JSON.stringify(run)} as the only install`, () => {
      assert.deepEqual(codesForSteps(CHECKOUT, PNPM_SETUP, NODE_SETUP, { run }), [
        'CI_FROZEN_INSTALL',
      ]);
    });
  }

  // Break caught: text that only mentions a frozen install, or turns the freeze off, counted as the install: the
  // flag switched off or negated, the command named inside an echo or a comment, the command not at the start of
  // its line, another install run when the frozen one fails, a flag that only starts like the real one.
  const notAFrozenInstall = [
    'pnpm install --frozen-lockfile=false',
    'pnpm install --frozen-lockfile=0',
    'pnpm install --frozen-lockfile --no-frozen-lockfile',
    'pnpm install --no-frozen-lockfile --frozen-lockfile',
    'pnpm install --frozen-lockfile=false --frozen-lockfile',
    'pnpm install --frozen-lockfilee',
    'pnpm install --frozen-lockfile-ish',
    'echo "pnpm ci"',
    'echo pnpm install --frozen-lockfile',
    'echo "pnpm install --frozen-lockfile"',
    '# pnpm install --frozen-lockfile',
    '    # pnpm install --frozen-lockfile',
    '# pnpm ci',
    'pnpm install # --frozen-lockfile',
    'pnpm install --frozen-lockfile || pnpm install',
    'if false; then pnpm install --frozen-lockfile; fi',
    'echo start && pnpm install --frozen-lockfile',
    'pnpm cinema',
    'pnpm ci-extra',
    'pnpm run install --frozen-lockfile',
    'pnpm install --frozen-lockfile=',
    'pnpm install --frozen-lockfile --frozen-lockfile=trueish',
    'pnpm install && pnpm run build --frozen-lockfile',
    'pnpm install --frozen-lockfile && pnpm install --no-frozen-lockfile',
    'pnpm install --frozen-lockfile; pnpm install --frozen-lockfile=false',
    'npm ci',
    'yarn install --frozen-lockfile',
    'echo "pnpm ci"\npnpm install',
    '# pnpm install --frozen-lockfile\npnpm install',
  ];
  for (const run of notAFrozenInstall) {
    it(`rejects ${JSON.stringify(run)} as the only install`, () => {
      assert.deepEqual(codesForSteps(CHECKOUT, PNPM_SETUP, NODE_SETUP, { run }), [
        'CI_FROZEN_INSTALL',
      ]);
    });
  }

  it('rejects an install that is only named in the name of a step', () => {
    const named = { name: 'pnpm install --frozen-lockfile', run: 'pnpm run build' };
    assert.deepEqual(codesForSteps(CHECKOUT, PNPM_SETUP, NODE_SETUP, named), ['CI_FROZEN_INSTALL']);
  });

  const frozenInstalls = [
    'pnpm install --frozen-lockfile',
    'pnpm ci',
    '  pnpm install --frozen-lockfile  ',
    'pnpm install --frozen-lockfile=true',
    'pnpm install --frozen-lockfile --ignore-scripts',
    'pnpm install --frozen-lockfile && pnpm run build',
    'pnpm install --frozen-lockfile # the lockfile decides',
    'pnpm install --frozen-lockfile # never --no-frozen-lockfile',
    'echo start\npnpm install --frozen-lockfile\necho done',
    '# no floating installs\npnpm install --frozen-lockfile',
    'pnpm install \\\n  --frozen-lockfile',
    'pnpm install --frozen-lockfile\r\npnpm run build',
  ];
  for (const run of frozenInstalls) {
    it(`accepts ${JSON.stringify(run)} as the install`, () => {
      assert.deepEqual(codesForSteps(CHECKOUT, PNPM_SETUP, NODE_SETUP, { run }), []);
    });
  }

  // Break caught: a mutable tag or branch lets an action's code change without a reviewed commit.
  // The last four are a full SHA with something after it or in front of the hex digits: a reference that merely
  // contains the SHA is not the SHA, and the text after it can name another commit, tag or path.
  const mutableRefs = [
    'v7',
    'v7.0.1',
    'main',
    SHA.slice(0, 39),
    SHA.toUpperCase(),
    `${SHA}a`,
    `${SHA}-v7`,
    `${SHA} extra`,
    `v${SHA}`,
  ];
  for (const ref of mutableRefs) {
    it(`rejects action reference @${ref}`, () => {
      const unpinned = { uses: `actions/checkout@${ref}` };
      assert.deepEqual(codesForSteps(unpinned, PNPM_SETUP, NODE_SETUP, FROZEN_INSTALL), [
        'CI_ACTION_UNPINNED',
      ]);
    });
  }

  it('does not require a commit SHA for a repository-local action', () => {
    const local = { uses: './.github/actions/setup' };
    const localActions = {
      './.github/actions/setup': stringify({ runs: { using: 'composite', steps: [] } }),
    };
    const codes = findPinProblems({
      ...GOOD,
      ciWorkflow: workflowOf(local, CHECKOUT, PNPM_SETUP, NODE_SETUP, FROZEN_INSTALL),
      localActions,
    }).map((problem) => problem.code);
    assert.deepEqual(codes, []);
  });

  // Break caught: an implementation that stops at the first problem hides the rest.
  it('reports every independent problem', () => {
    const codes = codesForSteps(
      { uses: 'actions/checkout@v7' },
      { ...PNPM_SETUP, with: { version: 10 } },
      { ...NODE_SETUP, with: { 'node-version': '22' } },
      { run: 'pnpm install' },
    );
    assert.deepEqual(codes.toSorted(), [
      'CI_ACTION_UNPINNED',
      'CI_FROZEN_INSTALL',
      'CI_NODE_PIN',
      'CI_PNPM_PIN',
    ]);
  });

  // Break caught: an emptied workflow file crashing the check instead of being reported.
  it('reports an empty workflow file', () => {
    assert.deepEqual(codesFor({ ciWorkflow: '' }).toSorted(), [
      'CI_FROZEN_INSTALL',
      'CI_JAVA_PIN',
      'CI_NODE_PIN',
      'CI_PNPM_PIN',
    ]);
  });
});

// The toolchain and install steps live once, in a composite action the jobs share. The pins must hold for the
// steps it contains exactly as if they were written in the workflow.
describe('CI composite actions', () => {
  const SETUP = './.github/actions/setup';
  const LOCAL: Step = { uses: SETUP };

  function compositeOf(...steps: Step[]): string {
    return stringify({ name: 'Set up', runs: { using: 'composite', steps } });
  }

  const GOOD_COMPOSITE = compositeOf(PNPM_SETUP, NODE_SETUP, { ...FROZEN_INSTALL, shell: 'bash' });

  /** Problem codes when the workflow is `steps` and the setup action is `composite` (absent when undefined). */
  function codesWith(composite: string | undefined, ...steps: Step[]): string[] {
    const localActions: Record<string, string> =
      composite === undefined ? {} : { [SETUP]: composite };
    return findPinProblems({ ...GOOD, ciWorkflow: workflowOf(...steps), localActions }).map(
      (problem) => problem.code,
    );
  }

  it('accepts pins that are all inside the composite action', () => {
    assert.deepEqual(codesWith(GOOD_COMPOSITE, CHECKOUT, LOCAL), []);
  });

  // Break caught: moving the setup into a shared action and so putting it out of the check's sight.
  it('finds a hard-coded Node version inside the composite action', () => {
    const drifted = compositeOf(
      PNPM_SETUP,
      { ...NODE_SETUP, with: { 'node-version': '22' } },
      FROZEN_INSTALL,
    );
    assert.deepEqual(codesWith(drifted, CHECKOUT, LOCAL), ['CI_NODE_PIN']);
  });

  it('finds a hard-coded pnpm version inside the composite action', () => {
    const drifted = compositeOf(
      { ...PNPM_SETUP, with: { version: 10 } },
      NODE_SETUP,
      FROZEN_INSTALL,
    );
    assert.deepEqual(codesWith(drifted, CHECKOUT, LOCAL), ['CI_PNPM_PIN']);
  });

  it('finds a mutable action reference inside the composite action', () => {
    const drifted = compositeOf(PNPM_SETUP, {
      uses: 'actions/setup-node@v7',
      with: NODE_SETUP.with,
    });
    assert.deepEqual(codesWith(drifted, CHECKOUT, LOCAL, FROZEN_INSTALL), ['CI_ACTION_UNPINNED']);
  });

  it('finds an install that is not frozen inside the composite action', () => {
    const drifted = compositeOf(PNPM_SETUP, NODE_SETUP, { run: 'pnpm install', shell: 'bash' });
    assert.deepEqual(codesWith(drifted, CHECKOUT, LOCAL), ['CI_FROZEN_INSTALL']);
  });

  // Break caught: a workflow that names a local action nobody can read passing as though it were set up.
  it('reports a local action whose file is missing', () => {
    assert.deepEqual(
      codesWith(undefined, CHECKOUT, PNPM_SETUP, NODE_SETUP, FROZEN_INSTALL, LOCAL),
      ['CI_LOCAL_ACTION_MISSING'],
    );
  });

  it('follows a composite action that uses another', () => {
    const inner = compositeOf(PNPM_SETUP, NODE_SETUP, FROZEN_INSTALL);
    const outer = compositeOf({ uses: './.github/actions/inner' });
    const codes = findPinProblems({
      ...GOOD,
      ciWorkflow: workflowOf(CHECKOUT, LOCAL),
      localActions: { [SETUP]: outer, './.github/actions/inner': inner },
    }).map((problem) => problem.code);
    assert.deepEqual(codes, []);
  });

  it('stops at an action that uses itself', () => {
    const loop = compositeOf(PNPM_SETUP, NODE_SETUP, FROZEN_INSTALL, LOCAL);
    assert.deepEqual(codesWith(loop, CHECKOUT, LOCAL), []);
  });
});

// Hosted runners come from two clouds under one label, and the default package mirror of the Amazon ones gave a WebKit job its system libraries at 93 kB/s (22 minutes, the job cancelled at its limit,
// three times running). No job that installs a package with apt may take the default: the setup action puts the fast mirror first, and every such job starts with it.
describe('CI package mirror', () => {
  const SETUP = './.github/actions/setup';
  const LOCAL: Step = { uses: SETUP };
  const MIRROR: Step = {
    name: 'Use the package mirror that is fast from every runner',
    shell: 'bash',
    run: [
      'printf \'http://azure.archive.ubuntu.com/ubuntu/\\tpriority:1\\n\' > "$RUNNER_TEMP/apt-mirrors.txt"',
      'sudo install -m 644 "$RUNNER_TEMP/apt-mirrors.txt" /etc/apt/apt-mirrors.txt',
    ].join('\n'),
  };
  const DISPLAY: Step = { run: 'sudo apt-get install --no-install-recommends --yes xvfb xauth' };
  const BROWSERS: Step = {
    run: 'pnpm --filter @melarc/e2e exec playwright install --with-deps webkit',
  };

  const compositeOf = (...steps: Step[]): string =>
    stringify({ name: 'Set up', runs: { using: 'composite', steps } });
  const SETUP_WITH_MIRROR = compositeOf(MIRROR, PNPM_SETUP, NODE_SETUP, {
    ...FROZEN_INSTALL,
    shell: 'bash',
  });

  /** The mirror problems of a workflow of one job with these steps, and the setup action `composite`. */
  function mirrorCodes(composite: string, ...steps: Step[]): string[] {
    return findPinProblems({
      ...GOOD,
      ciWorkflow: workflowOf(...steps),
      localActions: { [SETUP]: composite },
    })
      .map((problem) => problem.code)
      .filter((code) => code === 'CI_APT_MIRROR');
  }

  it('needs nothing of a job that installs no package with apt', () => {
    assert.deepEqual(mirrorCodes(compositeOf(PNPM_SETUP, NODE_SETUP), CHECKOUT, LOCAL), []);
  });

  it('accepts a job whose setup action puts the mirror first, before apt and before the browsers', () => {
    assert.deepEqual(mirrorCodes(SETUP_WITH_MIRROR, CHECKOUT, LOCAL, BROWSERS, DISPLAY), []);
  });

  // Break caught: a job that takes the default mirror, which is the Amazon one on a third of the runners.
  it('rejects a job that installs with apt and never put the mirror first', () => {
    const without = compositeOf(PNPM_SETUP, NODE_SETUP, { ...FROZEN_INSTALL, shell: 'bash' });
    assert.deepEqual(mirrorCodes(without, CHECKOUT, LOCAL, DISPLAY), ['CI_APT_MIRROR']);
    assert.deepEqual(mirrorCodes(without, CHECKOUT, LOCAL, BROWSERS), ['CI_APT_MIRROR']);
    assert.deepEqual(
      mirrorCodes(without, CHECKOUT, LOCAL, {
        run: 'pnpm --filter @melarc/e2e exec playwright install-deps webkit',
      }),
      ['CI_APT_MIRROR'],
    );
  });

  // Break caught: the pin put after the step that needs it, or in a job that does not start with the action.
  it('rejects an apt step that comes before the step that puts the mirror first', () => {
    assert.deepEqual(mirrorCodes(SETUP_WITH_MIRROR, CHECKOUT, DISPLAY, LOCAL), ['CI_APT_MIRROR']);
    assert.deepEqual(mirrorCodes(SETUP_WITH_MIRROR, CHECKOUT, BROWSERS), ['CI_APT_MIRROR']);
  });

  it('judges each job on its own', () => {
    const text = stringify({
      name: 'CI',
      jobs: {
        pinned: { 'runs-on': 'ubuntu-24.04', steps: [CHECKOUT, LOCAL, DISPLAY, JAVA_SETUP] },
        bare: { 'runs-on': 'ubuntu-24.04', steps: [CHECKOUT, BROWSERS, JAVA_SETUP] },
      },
    });
    const found = findPinProblems({
      ...GOOD,
      ciWorkflow: text,
      localActions: { [SETUP]: SETUP_WITH_MIRROR },
    }).filter((problem) => problem.code === 'CI_APT_MIRROR');
    assert.equal(found.length, 1);
    assert.match(found[0]?.message ?? '', /Job bare /);
  });

  // Break caught: a step that has the look of the pin and does not do it: it only names the mirror, can be skipped, cannot fail the job, or answers its failure with another command.
  const imitations: [label: string, step: Step][] = [
    [
      'only echoes the names',
      {
        shell: 'bash',
        run: 'echo "http://azure.archive.ubuntu.com/ubuntu/ for /etc/apt/apt-mirrors.txt"',
      },
    ],
    ['only names them in a comment', { shell: 'bash', run: `# ${String(MIRROR.run)}\ntrue` }],
    ['has a condition', { ...MIRROR, if: "runner.environment == 'github-hosted'" }],
    ['may fail without failing the job', { ...MIRROR, 'continue-on-error': true }],
    ['answers a failure with another command', { ...MIRROR, run: `${String(MIRROR.run)} || true` }],
    [
      'writes another mirror',
      {
        shell: 'bash',
        run: "printf 'http://us-east-2.ec2.archive.ubuntu.com/ubuntu/\\n' | sudo tee /etc/apt/apt-mirrors.txt",
      },
    ],
  ];
  for (const [label, step] of imitations) {
    it(`rejects a step that ${label}`, () => {
      assert.deepEqual(
        mirrorCodes(compositeOf(step, PNPM_SETUP, NODE_SETUP), CHECKOUT, LOCAL, DISPLAY),
        ['CI_APT_MIRROR'],
      );
    });
  }
});

// The hosted runner images carry apt sources this repository never uses. The Microsoft one (packages.microsoft.com) answered 403 to `apt-get update` in three browser jobs on 12 December 2026, and
// `playwright install --with-deps` runs that update first, so one source that does not answer fails a job before a test runs (apt does not retry a 403). No job that installs a package with apt may
// keep that source: the setup action takes it out, and every such job starts with it.
describe('CI Microsoft package source', () => {
  const SETUP = './.github/actions/setup';
  const LOCAL: Step = { uses: SETUP };
  const LEAVE_OUT: Step = {
    name: "Leave the runner's Microsoft package source out of apt",
    shell: 'bash',
    run: `for source in /etc/apt/sources.list.d/*; do
  if grep -qs 'packages\\.microsoft\\.com' "$source"; then
    echo "Leaving out of apt: $source"
    sudo rm -f -- "$source"
  fi
done`,
  };
  const DISPLAY: Step = { run: 'sudo apt-get install --no-install-recommends --yes xvfb xauth' };
  const BROWSERS: Step = {
    run: 'pnpm --filter @melarc/e2e exec playwright install --with-deps webkit',
  };

  const compositeOf = (...steps: Step[]): string =>
    stringify({ name: 'Set up', runs: { using: 'composite', steps } });
  const SETUP_WITH_THE_STEP = compositeOf(LEAVE_OUT, PNPM_SETUP, NODE_SETUP, {
    ...FROZEN_INSTALL,
    shell: 'bash',
  });

  /** The Microsoft-source problems of a workflow of one job with these steps, and the setup action `composite`. */
  function microsoftCodes(composite: string, ...steps: Step[]): string[] {
    return findPinProblems({
      ...GOOD,
      ciWorkflow: workflowOf(...steps),
      localActions: { [SETUP]: composite },
    })
      .map((problem) => problem.code)
      .filter((code) => code === 'CI_APT_MICROSOFT_SOURCE');
  }

  it('needs nothing of a job that installs no package with apt', () => {
    assert.deepEqual(microsoftCodes(compositeOf(PNPM_SETUP, NODE_SETUP), CHECKOUT, LOCAL), []);
  });

  it('accepts a job whose setup action leaves the source out, before apt and before the browsers', () => {
    assert.deepEqual(microsoftCodes(SETUP_WITH_THE_STEP, CHECKOUT, LOCAL, BROWSERS, DISPLAY), []);
  });

  // Break caught: a job that installs with apt while the runner's Microsoft source is still in apt's list, which fails the job on a day that source answers 403.
  it('rejects a job that installs with apt and never left the source out', () => {
    const without = compositeOf(PNPM_SETUP, NODE_SETUP, { ...FROZEN_INSTALL, shell: 'bash' });
    assert.deepEqual(microsoftCodes(without, CHECKOUT, LOCAL, DISPLAY), [
      'CI_APT_MICROSOFT_SOURCE',
    ]);
    assert.deepEqual(microsoftCodes(without, CHECKOUT, LOCAL, BROWSERS), [
      'CI_APT_MICROSOFT_SOURCE',
    ]);
    assert.deepEqual(
      microsoftCodes(without, CHECKOUT, LOCAL, {
        run: 'pnpm --filter @melarc/e2e exec playwright install-deps webkit',
      }),
      ['CI_APT_MICROSOFT_SOURCE'],
    );
  });

  // Break caught: the step put after the apt step it is for, or in a job that does not start with the action.
  it('rejects an apt step that comes before the step that leaves the source out', () => {
    assert.deepEqual(microsoftCodes(SETUP_WITH_THE_STEP, CHECKOUT, DISPLAY, LOCAL), [
      'CI_APT_MICROSOFT_SOURCE',
    ]);
    assert.deepEqual(microsoftCodes(SETUP_WITH_THE_STEP, CHECKOUT, BROWSERS), [
      'CI_APT_MICROSOFT_SOURCE',
    ]);
  });

  it('judges each job on its own', () => {
    const text = stringify({
      name: 'CI',
      jobs: {
        pinned: { 'runs-on': 'ubuntu-24.04', steps: [CHECKOUT, LOCAL, DISPLAY, JAVA_SETUP] },
        bare: { 'runs-on': 'ubuntu-24.04', steps: [CHECKOUT, BROWSERS, JAVA_SETUP] },
      },
    });
    const found = findPinProblems({
      ...GOOD,
      ciWorkflow: text,
      localActions: { [SETUP]: SETUP_WITH_THE_STEP },
    }).filter((problem) => problem.code === 'CI_APT_MICROSOFT_SOURCE');
    assert.equal(found.length, 1);
    assert.match(found[0]?.message ?? '', /Job bare /);
  });

  // Break caught: a step that has the look of the pin and does not do it: it only names the source, removes another file, can be skipped, cannot fail the job, or answers its failure with another command.
  const imitations: [label: string, step: Step][] = [
    [
      'only echoes the names',
      {
        shell: 'bash',
        run: 'echo "packages.microsoft.com in /etc/apt/sources.list.d"',
      },
    ],
    [
      'only names them in a comment',
      {
        shell: 'bash',
        run: `${String(LEAVE_OUT.run)
          .split('\n')
          .map((line) => `# ${line}`)
          .join('\n')}\ntrue`,
      },
    ],
    [
      'removes a file that is not the Microsoft source',
      { shell: 'bash', run: 'sudo rm -f /etc/apt/sources.list.d/ubuntu.sources' },
    ],
    ['has a condition', { ...LEAVE_OUT, if: "runner.environment == 'github-hosted'" }],
    ['may fail without failing the job', { ...LEAVE_OUT, 'continue-on-error': true }],
    [
      'answers a failure with another command',
      { ...LEAVE_OUT, run: `${String(LEAVE_OUT.run)} || true` },
    ],
  ];
  for (const [label, step] of imitations) {
    it(`rejects a step that ${label}`, () => {
      assert.deepEqual(
        microsoftCodes(compositeOf(step, PNPM_SETUP, NODE_SETUP), CHECKOUT, LOCAL, DISPLAY),
        ['CI_APT_MICROSOFT_SOURCE'],
      );
    });
  }
});

// Reading the pin sources from a directory finds the local actions the workflow uses, and the ones those use.
describe('reading the pin sources from a repository', () => {
  const directories: string[] = [];
  after(() => {
    for (const directory of directories) rmSync(directory, { recursive: true, force: true });
  });

  function repositoryWith(files: Record<string, string>): string {
    const root = mkdtempSync(join(tmpdir(), 'melarc-pins-'));
    directories.push(root);
    const everything = {
      '.node-version': '24.15.0\n',
      '.java-version': '21.0.12\n',
      'package.json': JSON.stringify(GOOD_PACKAGE_JSON),
      ...files,
    };
    for (const [path, content] of Object.entries(everything)) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), content);
    }
    return root;
  }

  const action = (...steps: Step[]): string => stringify({ runs: { using: 'composite', steps } });
  const OUTER = './.github/actions/outer';
  const INNER = './.github/actions/inner';
  const workflow = workflowOf(CHECKOUT, { uses: OUTER }, FROZEN_INSTALL);

  it('finds a local action and the action it uses in turn', () => {
    const inner = action(PNPM_SETUP, NODE_SETUP);
    const root = repositoryWith({
      '.github/workflows/ci.yml': workflow,
      '.github/actions/outer/action.yml': action({ uses: INNER }),
      '.github/actions/inner/action.yml': inner,
    });
    const inputs = readPinInputs(root);
    assert.deepEqual(Object.keys(inputs.localActions ?? {}).toSorted(), [INNER, OUTER]);
    assert.deepEqual(findPinProblems(inputs), []);
  });

  // Break caught: a pin put wrong in an action that another action pulls in, out of the check's sight.
  it('checks the steps of the nested action', () => {
    const drifted = action(PNPM_SETUP, { ...NODE_SETUP, with: { 'node-version': '22' } });
    const root = repositoryWith({
      '.github/workflows/ci.yml': workflow,
      '.github/actions/outer/action.yml': action({ uses: INNER }),
      '.github/actions/inner/action.yml': drifted,
    });
    const codes = findPinProblems(readPinInputs(root)).map((problem) => problem.code);
    assert.deepEqual(codes, ['CI_NODE_PIN']);
  });

  it('reads an action file spelled action.yaml', () => {
    const root = repositoryWith({
      '.github/workflows/ci.yml': workflowOf(CHECKOUT, { uses: OUTER }, FROZEN_INSTALL),
      '.github/actions/outer/action.yaml': action(PNPM_SETUP, NODE_SETUP),
    });
    assert.deepEqual(findPinProblems(readPinInputs(root)), []);
  });

  it('reports a local action whose folder holds no action file', () => {
    const root = repositoryWith({ '.github/workflows/ci.yml': workflow });
    const codes = findPinProblems(readPinInputs(root)).map((problem) => problem.code);
    assert.ok(codes.includes('CI_LOCAL_ACTION_MISSING'));
  });
});

describe('this repository', () => {
  // Break caught: .node-version, package.json and the CI workflow drifting apart in a real commit.
  it('keeps its Node.js, pnpm and CI pins consistent', () => {
    const repositoryRoot = resolve(import.meta.dirname, '..');
    assert.deepEqual(findPinProblems(readPinInputs(repositoryRoot)), []);
  });
});
