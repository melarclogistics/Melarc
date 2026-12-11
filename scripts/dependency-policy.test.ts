import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

import { parse, stringify } from 'yaml';

import {
  AUDIT_EXCEPTIONS,
  CUSTOMISATION_FILES,
  findPolicyProblems,
  OVERRIDE_EXCEPTIONS,
  readPolicyInputs,
  type AuditException,
  type OverrideException,
  type PolicyInputs,
} from './dependency-policy.ts';

type Json = Record<string, unknown>;

const root = resolve(import.meta.dirname, '..');

const INTEGRITY = 'sha512-0123456789abcdef';

/** A lockfile that keeps the policy: two importers, a workspace link, registry packages with integrity hashes. */
function goodLock(): Json {
  return {
    lockfileVersion: '9.0',
    settings: { autoInstallPeers: true, excludeLinksFromLockfile: false },
    importers: {
      '.': { devDependencies: { yaml: { specifier: '2.9.1', version: '2.9.1' } } },
      'apps/a': {
        dependencies: {
          '@x/lib': { specifier: 'workspace:*', version: 'link:../../packages/lib' },
          left: { specifier: '1.2.3', version: '1.2.3(peer@4.5.6)' },
        },
      },
      'packages/lib': { dependencies: { left: { specifier: '1.2.3', version: '1.2.3' } } },
    },
    packages: {
      'yaml@2.9.1': { resolution: { integrity: INTEGRITY }, engines: { node: '>= 14' } },
      'left@1.2.3': { resolution: { integrity: INTEGRITY } },
      '@scope/pkg@0.0.1-beta.2+build.5': { resolution: { integrity: INTEGRITY } },
    },
    snapshots: {
      'yaml@2.9.1': {},
      'left@1.2.3(peer@4.5.6)': { dependencies: { peer: '4.5.6' } },
      '@scope/pkg@0.0.1-beta.2+build.5': {},
    },
  };
}

const GOOD_WORKSPACE = `
packages:
  - apps/*
  - packages/*
allowBuilds:
  '@scarf/scarf': false
  esbuild: false
engineStrict: true
peerDependencyRules:
  allowedVersions:
    openapi-typescript>typescript: '6'
`;

function goodInputs(): PolicyInputs {
  return {
    packageJsons: {
      'package.json': { name: 'root', devDependencies: { yaml: '2.9.1' } },
      'apps/a/package.json': {
        name: '@x/a',
        dependencies: { '@x/lib': 'workspace:*', left: '1.2.3' },
        devDependencies: { vitest: '5.0.3' },
      },
      'packages/lib/package.json': { name: '@x/lib', dependencies: { left: '1.2.3' } },
    },
    workspaceYaml: GOOD_WORKSPACE,
    lockfile: stringify(goodLock()),
    workspaceDirectories: ['apps/a', 'packages/lib'],
    customisationFiles: [],
    today: '2026-11-18',
  };
}

/** The distinct problem codes for good inputs after `change` has edited them. */
function codesWith(change: (inputs: PolicyInputs, lock: Json) => void): string[] {
  const inputs = goodInputs();
  const lock = goodLock();
  change(inputs, lock);
  const found = findPolicyProblems({ ...inputs, lockfile: stringify(lock) });
  return [...new Set(found.map((problem) => problem.code))].toSorted();
}

const lockOf = (lock: Json, section: string): Json => lock[section] as Json;
const packageJson = (inputs: PolicyInputs, path: string): Json => {
  const found = inputs.packageJsons[path];
  assert.ok(typeof found === 'object' && found !== null);
  return found as Json;
};

describe('a lockfile and manifests that keep the policy', () => {
  it('are accepted', () => {
    assert.deepEqual(findPolicyProblems(goodInputs()), []);
  });
});

describe('dependency specifiers', () => {
  const accepted = ['1.2.3', '0.0.0', '10.20.30', '1.2.3-beta.1', '1.2.3+build.5', 'workspace:*'];
  for (const specifier of accepted) {
    it(`accepts ${specifier}`, () => {
      assert.deepEqual(
        codesWith((inputs) => {
          packageJson(inputs, 'apps/a/package.json').devDependencies = { tool: specifier };
        }),
        // Only the manifest and the lockfile disagree, which this policy does not check here.
        [],
      );
    });
  }

  // Break caught: a range, tag, alias or remote source in a manifest, so what runs is no longer what was
  // reviewed (a refresh of the lockfile moves it, or the source behind it changes).
  const rejected = [
    '^1.2.3',
    '~1.2.3',
    '>=1.2.3',
    '>1',
    '<2',
    '1.x',
    '1.2.x',
    '1.2',
    '1',
    '*',
    'x',
    '',
    'latest',
    'next',
    '1.2.3 - 2.0.0',
    '1.2.3 || 2.0.0',
    '=1.2.3',
    'v1.2.3',
    '1.2.3 ',
    ' 1.2.3',
    '1.2.3 extra',
    '1.2.3\n',
    'workspace:^',
    'workspace:~',
    'workspace:1.2.3',
    'workspace:../x',
    'npm:left@1.2.3',
    'git+https://github.com/x/y.git',
    'github:x/y',
    'x/y',
    'https://example.com/x.tgz',
    'http://example.com/x.tgz',
    'file:../x',
    'link:../x',
    'portal:../x',
    'catalog:',
    'catalog:default',
  ];
  for (const field of [
    'dependencies',
    'devDependencies',
    'optionalDependencies',
    'peerDependencies',
  ]) {
    it(`rejects each of ${String(rejected.length)} non-exact specifiers in ${field}`, () => {
      for (const specifier of rejected) {
        assert.deepEqual(
          codesWith((inputs) => {
            packageJson(inputs, 'apps/a/package.json')[field] = { tool: specifier };
          }),
          ['SPECIFIER_NOT_EXACT'],
          JSON.stringify(specifier),
        );
      }
    });
  }

  it('rejects a specifier that is not a string', () => {
    for (const specifier of [1, null, true, ['1.2.3'], { version: '1.2.3' }]) {
      assert.deepEqual(
        codesWith((inputs) => {
          packageJson(inputs, 'apps/a/package.json').dependencies = { tool: specifier };
        }),
        ['SPECIFIER_NOT_EXACT'],
        JSON.stringify(specifier),
      );
    }
  });

  it('holds the root manifest and every workspace manifest to it', () => {
    for (const path of ['package.json', 'apps/a/package.json', 'packages/lib/package.json']) {
      assert.deepEqual(
        codesWith((inputs) => {
          packageJson(inputs, path).dependencies = { tool: '^1.0.0' };
        }),
        ['SPECIFIER_NOT_EXACT'],
        path,
      );
    }
  });

  it('names the manifest, the field and the dependency in the problem', () => {
    const inputs = goodInputs();
    packageJson(inputs, 'apps/a/package.json').devDependencies = { tool: '^1.0.0' };
    const [problem] = findPolicyProblems(inputs);
    assert.match(
      problem?.message ?? '',
      /apps\/a\/package\.json: devDependencies\.tool is "\^1\.0\.0"/,
    );
  });
});

describe('settings that rewrite what is resolved', () => {
  const keys = [
    'overrides',
    'resolutions',
    'patchedDependencies',
    'packageExtensions',
    'pnpmfile',
    'globalPnpmfile',
  ];

  // Break caught: a version or a patch put in place of what the lockfile resolves, out of sight of a reviewer
  // who reads the dependency lists.
  for (const key of keys) {
    it(`rejects ${key} in a manifest, at the top level and under pnpm`, () => {
      for (const path of ['package.json', 'apps/a/package.json']) {
        assert.deepEqual(
          codesWith((inputs) => {
            packageJson(inputs, path)[key] = { left: '9.9.9' };
          }),
          ['FORBIDDEN_SETTING'],
          `${path}: ${key}`,
        );
        assert.deepEqual(
          codesWith((inputs) => {
            packageJson(inputs, path).pnpm = { [key]: { left: '9.9.9' } };
          }),
          ['FORBIDDEN_SETTING'],
          `${path}: pnpm.${key}`,
        );
      }
    });

    it(`rejects ${key} in pnpm-workspace.yaml`, () => {
      assert.deepEqual(
        codesWith((inputs) => {
          inputs.workspaceYaml = `${GOOD_WORKSPACE}\n${key}:\n  left: 9.9.9\n`;
        }),
        ['FORBIDDEN_SETTING'],
      );
    });
  }

  it('rejects a lockfile that records overrides, patches or a pnpmfile', () => {
    for (const key of ['overrides', 'patchedDependencies', 'pnpmfileChecksum']) {
      assert.deepEqual(
        codesWith((_, lock) => {
          lock[key] = key === 'pnpmfileChecksum' ? 'abc' : { left: '9.9.9' };
        }),
        ['FORBIDDEN_SETTING'],
        key,
      );
    }
  });

  it('does not take a dependency named like a setting for the setting', () => {
    assert.deepEqual(
      codesWith((inputs, lock) => {
        packageJson(inputs, 'apps/a/package.json').dependencies = { overrides: '1.0.0' };
        lockOf(lock, 'importers')['apps/a'] = {
          dependencies: { overrides: { specifier: '1.0.0', version: '1.0.0' } },
        };
      }),
      [],
    );
  });

  // Break caught: code that changes an install, by its file name, though no setting names it.
  for (const file of CUSTOMISATION_FILES) {
    it(`rejects ${file} in the repository`, () => {
      assert.deepEqual(
        codesWith((inputs) => {
          inputs.customisationFiles = [file];
        }),
        ['CUSTOMISATION_FILE'],
      );
    });
  }

  it('looks for the customisation files that pnpm reads', () => {
    for (const file of ['.pnpmfile.cjs', '.pnpmfile.mjs', 'patches']) {
      assert.ok(CUSTOMISATION_FILES.includes(file), file);
    }
  });
});

describe('dependency build scripts', () => {
  // Break caught: a package allowed to run code at install time.
  for (const [label, value] of [
    ['true', 'true'],
    ['a name with "true"', "'true'"],
    ['a name with a path', '"./approved.js"'],
    ['a name with nothing', 'null'],
  ] as const) {
    it(`rejects an allowBuilds entry that is ${label}`, () => {
      assert.deepEqual(
        codesWith((inputs) => {
          inputs.workspaceYaml = GOOD_WORKSPACE.replace('esbuild: false', `esbuild: ${value}`);
        }),
        ['BUILD_ALLOWED'],
      );
    });
  }

  it('rejects allowBuilds that is not a map of names to false', () => {
    for (const text of ['allowBuilds: true', 'allowBuilds:\n  - esbuild', 'allowBuilds: false']) {
      assert.deepEqual(
        codesWith((inputs) => {
          inputs.workspaceYaml = GOOD_WORKSPACE.replace(
            /allowBuilds:[\s\S]*?engineStrict/,
            `${text}\nengineStrict`,
          );
        }),
        ['BUILD_ALLOWED'],
        text,
      );
    }
  });

  it('accepts a workspace that does not have allowBuilds at all, and one that has an empty map', () => {
    assert.deepEqual(
      codesWith((inputs) => {
        inputs.workspaceYaml = 'packages:\n  - apps/*\n';
      }),
      [],
    );
    assert.deepEqual(
      codesWith((inputs) => {
        inputs.workspaceYaml = 'packages:\n  - apps/*\nallowBuilds: {}\n';
      }),
      [],
    );
  });

  it('rejects the older and the blanket ways of approving builds', () => {
    for (const setting of [
      'onlyBuiltDependencies:\n  - esbuild\n',
      'dangerouslyAllowAllBuilds: true\n',
    ]) {
      assert.deepEqual(
        codesWith((inputs) => {
          inputs.workspaceYaml = `${GOOD_WORKSPACE}${setting}`;
        }),
        ['BUILD_ALLOWED'],
        setting,
      );
    }
    assert.deepEqual(
      codesWith((inputs) => {
        inputs.workspaceYaml = `${GOOD_WORKSPACE}onlyBuiltDependencies: []\ndangerouslyAllowAllBuilds: false\n`;
      }),
      [],
    );
  });

  it('keeps the exception the repository has documented: a peer range for the generator', () => {
    const settings: unknown = parse(GOOD_WORKSPACE);
    assert.ok(
      typeof settings === 'object' && settings !== null && 'peerDependencyRules' in settings,
    );
    assert.deepEqual(findPolicyProblems(goodInputs()), []);
  });
});

describe('what the lockfile resolves', () => {
  const pkg = (change: (packages: Json) => void) => (_: PolicyInputs, lock: Json) => {
    change(lockOf(lock, 'packages'));
  };

  // Break caught: a package that comes from somewhere else than the registry, by a URL, a repository, a folder
  // or a file, none of which has a published version whose hash can be compared.
  const sources: [label: string, key: string, entry: Json][] = [
    [
      'a tarball URL',
      'left@1.2.3',
      { resolution: { tarball: 'https://example.com/left-1.2.3.tgz' } },
    ],
    [
      'a tarball URL with an integrity hash',
      'left@1.2.3',
      { resolution: { tarball: 'https://example.com/left.tgz', integrity: INTEGRITY } },
    ],
    [
      'a git repository',
      'left@1.2.3',
      { resolution: { type: 'git', repo: 'https://github.com/x/left.git', commit: 'abc123' } },
    ],
    ['a folder', 'left@1.2.3', { resolution: { directory: '../left', type: 'directory' } }],
    ['a file', 'left@file:../left.tgz', { resolution: { integrity: INTEGRITY } }],
    [
      'a URL in the key',
      'left@https://example.com/left.tgz',
      { resolution: { integrity: INTEGRITY } },
    ],
    [
      'a git URL in the key',
      'left@git+https://github.com/x/left.git',
      { resolution: { integrity: INTEGRITY } },
    ],
    [
      'a shorthand repository in the key',
      'left@github:x/left',
      { resolution: { integrity: INTEGRITY } },
    ],
    ['an alias in the key', 'left@npm:other@1.2.3', { resolution: { integrity: INTEGRITY } }],
    ['a range in the key', 'left@^1.2.3', { resolution: { integrity: INTEGRITY } }],
    ['a link in the key', 'left@link:../left', { resolution: { integrity: INTEGRITY } }],
    ['no resolution', 'left@1.2.3', {}],
    ['no integrity', 'left@1.2.3', { resolution: {} }],
    ['a weak hash', 'left@1.2.3', { resolution: { integrity: 'md5-abc' } }],
    [
      'an integrity hash and a registry',
      'left@1.2.3',
      { resolution: { integrity: INTEGRITY, registry: 'https://x.example' } },
    ],
  ];
  for (const [label, key, entry] of sources) {
    it(`rejects a package resolved from ${label}`, () => {
      assert.deepEqual(
        codesWith(
          pkg((packages) => {
            Reflect.deleteProperty(packages, 'left@1.2.3');
            packages[key] = entry;
          }),
        ),
        ['LOCK_SOURCE'],
      );
    });
  }

  // Break caught: a key that starts like a registry version and goes on to name something else (a query, a
  // fragment, a path, more text), which a pattern open at the end would accept.
  it('rejects a package whose key has text after the version', () => {
    for (const key of [
      'left@1.2.3?tarball=x',
      'left@1.2.3#abc123',
      'left@1.2.3 evil',
      'left@1.2.3/sub',
      'left@1.2.3_x',
      'left@1.2.3.tgz',
      'left@1.2.3(peer@4.5.6)',
    ]) {
      assert.deepEqual(
        codesWith(
          pkg((packages) => {
            Reflect.deleteProperty(packages, 'left@1.2.3');
            packages[key] = { resolution: { integrity: INTEGRITY } };
          }),
        ),
        ['LOCK_SOURCE'],
        key,
      );
    }
  });

  it('rejects a snapshot whose key has text after the version and its peers', () => {
    for (const key of [
      'left@1.2.3?x=1',
      'left@1.2.3 evil',
      'left@1.2.3/sub',
      'left@1.2.3(peer',
      'left@1.2.3(peer)x',
    ]) {
      assert.deepEqual(
        codesWith((_, lock) => {
          lockOf(lock, 'snapshots')[key] = {};
        }),
        ['LOCK_SOURCE'],
        key,
      );
    }
  });

  it('rejects a snapshot that is not an exact registry version', () => {
    for (const key of [
      'left@file:../left',
      'left@https://example.com/l.tgz',
      'left@git+ssh://x/y.git',
      'left@^1.0.0',
    ]) {
      assert.deepEqual(
        codesWith((_, lock) => {
          lockOf(lock, 'snapshots')[key] = {};
        }),
        ['LOCK_SOURCE'],
        key,
      );
    }
  });

  it('accepts a scoped package, a prerelease, build metadata and peers in a snapshot key', () => {
    assert.deepEqual(
      codesWith(() => undefined),
      [],
    );
  });

  // Break caught: an importer resolved to a source, or locked from a specifier that is not exact.
  for (const version of [
    'file:../x',
    'https://example.com/x.tgz',
    'git+https://github.com/x/y.git',
    'npm:left@1.2.3',
    '^1.2.3',
    'github:x/y',
    '',
  ]) {
    it(`rejects an importer that resolves to ${JSON.stringify(version)}`, () => {
      assert.deepEqual(
        codesWith((_, lock) => {
          const importers = lockOf(lock, 'importers');
          importers['packages/lib'] = { dependencies: { left: { specifier: '1.2.3', version } } };
        }),
        ['LOCK_SOURCE'],
      );
    });
  }

  it('rejects an importer locked from a range', () => {
    assert.deepEqual(
      codesWith((_, lock) => {
        lockOf(lock, 'importers')['packages/lib'] = {
          dependencies: { left: { specifier: '^1.2.3', version: '1.2.3' } },
        };
      }),
      ['SPECIFIER_NOT_EXACT'],
    );
  });

  it('rejects an importer entry without a version', () => {
    assert.deepEqual(
      codesWith((_, lock) => {
        lockOf(lock, 'importers')['packages/lib'] = {
          dependencies: { left: { specifier: '1.2.3' } },
        };
      }),
      ['LOCK_SOURCE'],
    );
  });

  // Break caught: a link to a folder outside the workspace (or to one that is not a package), which would put
  // code the lockfile does not describe into node_modules.
  const links: [label: string, importer: string, specifier: string, version: string][] = [
    ['outside the repository', 'apps/a', 'workspace:*', 'link:../../../elsewhere'],
    ['to a folder that is not a package', 'apps/a', 'workspace:*', 'link:../../scripts'],
    ['to a package that is not in the workspace', 'apps/a', 'workspace:*', 'link:../b'],
    [
      'declared as a link in the manifest',
      'apps/a',
      'link:../../packages/lib',
      'link:../../packages/lib',
    ],
    ['declared as a version in the manifest', 'apps/a', '1.2.3', 'link:../../packages/lib'],
    ['from the root to a folder that is not a package', '.', 'workspace:*', 'link:tools'],
  ];
  for (const [label, importer, specifier, version] of links) {
    it(`rejects a link ${label}`, () => {
      assert.deepEqual(
        codesWith((_, lock) => {
          const importers = lockOf(lock, 'importers');
          importers[importer] = { dependencies: { '@x/lib': { specifier, version } } };
        }).filter((code) => code !== 'SPECIFIER_NOT_EXACT'),
        ['LOCK_LINK'],
      );
    });
  }

  it('accepts a link from the root to a package of the workspace', () => {
    assert.deepEqual(
      codesWith((_, lock) => {
        lockOf(lock, 'importers')['.'] = {
          devDependencies: { '@x/lib': { specifier: 'workspace:*', version: 'link:packages/lib' } },
        };
      }),
      [],
    );
  });

  // Break caught: a lockfile that cannot be read passing as though it held nothing wrong.
  it('says when there is nothing to check', () => {
    for (const text of [
      '',
      'just text',
      '[]',
      'importers: {}\npackages: {}\n',
      'importers:\n  .: {}\n',
      'packages:\n  a@1.0.0: {}\n',
    ]) {
      const found = findPolicyProblems({ ...goodInputs(), lockfile: text });
      assert.deepEqual(
        found.map((problem) => problem.code),
        ['LOCK_UNREADABLE'],
        JSON.stringify(text),
      );
    }
  });
});

// No override is recorded today: OVERRIDE_EXCEPTIONS is empty (the one there was, multer under @nestjs/platform-express 12.1.2, decision 7 of 24 October
// 2026, was removed on 11 December 2026, when 12.6.3 supplied multer 2.5.0). The mechanism stays for the next advisory whose fix a parent pins out of reach,
// and is proved here with a recorded exception of the test's own, handed to the policy through `inputs.overrideExceptions`.
describe('a recorded override exception: the mechanism, proved with multer under @nestjs/platform-express as the fixture', () => {
  const SELECTOR = '@nestjs/platform-express@12.1.2>multer';
  const PARENT = '@nestjs/platform-express@12.1.2';
  const FIXTURE_OVERRIDES: Readonly<Record<string, OverrideException>> = {
    [SELECTOR]: {
      dependency: 'multer',
      version: '2.5.0',
      parent: PARENT,
      advisory: 'GHSA-q7qp-rjg7-q26m',
      why: 'the fixture: a parent that pins a vulnerable multer.',
      removeWhen:
        'a @nestjs/platform-express release supplies a patched compatible multer (2.5.0 or later): upgrade it, delete the override from pnpm-workspace.yaml and run pnpm install.',
    },
  };

  /** Puts the exception in place the way pnpm records it: in the workspace file, the lockfile's `overrides`, and the snapshots it changes. */
  function withException(
    inputs: PolicyInputs,
    lock: Json,
    options: { workspace?: boolean; lockfile?: boolean; resolved?: string; parent?: string } = {},
  ): void {
    const { workspace = true, lockfile = true, resolved = '2.5.0', parent = PARENT } = options;
    inputs.overrideExceptions = FIXTURE_OVERRIDES;
    if (workspace) inputs.workspaceYaml = `${GOOD_WORKSPACE}\noverrides:\n  '${SELECTOR}': 2.5.0\n`;
    if (lockfile) lock.overrides = { [SELECTOR]: '2.5.0' };
    lockOf(lock, 'packages')[parent] = { resolution: { integrity: INTEGRITY } };
    lockOf(lock, 'packages')[`multer@${resolved}`] = { resolution: { integrity: INTEGRITY } };
    lockOf(lock, 'snapshots')[`${parent}(peer@4.5.6)`] = { dependencies: { multer: resolved } };
    lockOf(lock, 'snapshots')[`multer@${resolved}`] = {};
  }

  // Break caught: the exception refused, so that the advisory can be cleared only by leaving the audit stage red.
  it('is accepted when it is exactly the recorded one, in the workspace file and in the lockfile, and takes effect', () => {
    assert.deepEqual(
      codesWith((inputs, lock) => {
        withException(inputs, lock);
      }),
      [],
    );
  });

  // Break caught: an override let through because it was once the recorded one, or an empty map taken for the recorded exception.
  it('is recorded nowhere today: the repository holds no override, and the one that was is refused in both files', () => {
    assert.deepEqual(Object.keys(OVERRIDE_EXCEPTIONS), []);
    const inputs = goodInputs();
    const lock = goodLock();
    inputs.workspaceYaml = `${GOOD_WORKSPACE}\noverrides:\n  '${SELECTOR}': 2.5.0\n`;
    lock.overrides = { [SELECTOR]: '2.5.0' };
    const codes = findPolicyProblems({ ...inputs, lockfile: stringify(lock) }).map(
      (problem) => problem.code,
    );
    assert.deepEqual(codes.filter((code) => code === 'FORBIDDEN_SETTING').length, 2);
    for (const empty of [{}, undefined]) {
      const found = findPolicyProblems({
        ...goodInputs(),
        workspaceYaml: `${GOOD_WORKSPACE}\n${stringify({ overrides: empty ?? {} })}`,
      });
      assert.ok(
        found.some((problem) => problem.code === 'FORBIDDEN_SETTING'),
        'an empty overrides map is not the recorded exception either',
      );
    }
  });

  it('is recorded with the advisory it answers and the condition on which it goes', () => {
    // `find`, not an index: the compiler (noUncheckedIndexedAccess) and the linter disagree about whether an indexed entry may be absent.
    const recorded = Object.entries(FIXTURE_OVERRIDES).find(
      ([selector]) => selector === SELECTOR,
    )?.[1];
    assert.ok(recorded, 'the recorded exception is present');
    assert.equal(recorded.dependency, 'multer');
    assert.equal(recorded.version, '2.5.0');
    assert.equal(recorded.parent, PARENT);
    assert.equal(recorded.advisory, 'GHSA-q7qp-rjg7-q26m');
    assert.match(recorded.removeWhen, /@nestjs\/platform-express/);
    assert.deepEqual(Object.keys(FIXTURE_OVERRIDES), [SELECTOR]);
  });

  // Break caught: the policy loosened for overrides in general. Each of these is something other than the recorded exception.
  const notTheException: [label: string, overrides: Record<string, string>][] = [
    ['another version of multer', { [SELECTOR]: '2.5.1' }],
    ['a range for multer', { [SELECTOR]: '^2.5.0' }],
    ['the vulnerable version', { [SELECTOR]: '2.4.0' }],
    ['multer for every dependent', { multer: '2.5.0' }],
    ['another parent version', { '@nestjs/platform-express@12.1.3>multer': '2.5.0' }],
    ['a range of parent versions', { '@nestjs/platform-express@^12.1.2>multer': '2.5.0' }],
    [
      'another package under the same parent',
      { '@nestjs/platform-express@12.1.2>express': '5.2.1' },
    ],
    ['the exception beside another override', { [SELECTOR]: '2.5.0', left: '9.9.9' }],
    ['nothing at all', {}],
  ];
  for (const [label, overrides] of notTheException) {
    it(`refuses ${label}, in the workspace file and in the lockfile`, () => {
      assert.deepEqual(
        codesWith((inputs, lock) => {
          withException(inputs, lock, { workspace: false, lockfile: false });
          inputs.workspaceYaml = `${GOOD_WORKSPACE}\n${stringify({ overrides })}`;
        }).includes('FORBIDDEN_SETTING'),
        true,
        `workspace: ${label}`,
      );
      assert.deepEqual(
        codesWith((inputs, lock) => {
          withException(inputs, lock, { workspace: false, lockfile: false });
          lock.overrides = overrides;
        }).includes('FORBIDDEN_SETTING'),
        true,
        `lockfile: ${label}`,
      );
    });
  }

  // Break caught: the exception honoured wherever an override can be written, which would let a manifest rewrite what is resolved.
  it('is allowed in the workspace file and the lockfile only: a manifest, or a settings map, may not hold it', () => {
    for (const path of ['package.json', 'apps/a/package.json']) {
      assert.ok(
        codesWith((inputs, lock) => {
          withException(inputs, lock);
          packageJson(inputs, path).overrides = { [SELECTOR]: '2.5.0' };
        }).includes('FORBIDDEN_SETTING'),
        `${path}: overrides`,
      );
      assert.ok(
        codesWith((inputs, lock) => {
          withException(inputs, lock);
          packageJson(inputs, path).pnpm = { overrides: { [SELECTOR]: '2.5.0' } };
        }).includes('FORBIDDEN_SETTING'),
        `${path}: pnpm.overrides`,
      );
    }
    assert.ok(
      codesWith((inputs, lock) => {
        withException(inputs, lock);
        lock.settings = { ...(lock.settings as Json), overrides: { [SELECTOR]: '2.5.0' } };
      }).includes('FORBIDDEN_SETTING'),
      'lockfile settings.overrides',
    );
  });

  // Break caught: the exception opening the door to the other ways of rewriting what an install does.
  for (const key of ['resolutions', 'patchedDependencies', 'packageExtensions', 'pnpmfile']) {
    it(`leaves ${key} forbidden beside it`, () => {
      assert.ok(
        codesWith((inputs, lock) => {
          withException(inputs, lock);
          inputs.workspaceYaml = `${inputs.workspaceYaml}\n${key}:\n  left: 9.9.9\n`;
        }).includes('FORBIDDEN_SETTING'),
        key,
      );
    });
  }

  // Break caught: an exception that goes stale unseen, which would stay in the repository after Nest has moved on.
  it('is stale when only one of the two files records it', () => {
    assert.deepEqual(
      codesWith((inputs, lock) => {
        withException(inputs, lock, { lockfile: false });
      }),
      ['STALE_EXCEPTION'],
    );
    assert.deepEqual(
      codesWith((inputs, lock) => {
        withException(inputs, lock, { workspace: false });
      }),
      ['STALE_EXCEPTION'],
    );
  });

  /** The messages of the problems found after `change` has edited good inputs. */
  function messagesWith(change: (inputs: PolicyInputs, lock: Json) => void): string[] {
    const inputs = goodInputs();
    const lock = goodLock();
    change(inputs, lock);
    return findPolicyProblems({ ...inputs, lockfile: stringify(lock) }).map(
      (problem) => problem.message,
    );
  }

  // Break caught: the reason lost: a Nest upgrade that leaves the selector matching nothing must say that, and not only that something
  // is stale.
  it('is stale when the lockfile no longer resolves the Nest version it names, and says so', () => {
    const messages = messagesWith((inputs, lock) => {
      withException(inputs, lock, { parent: '@nestjs/platform-express@12.1.3' });
    });

    assert.equal(messages.length, 1);
    assert.match(
      messages[0] ?? '',
      /names @nestjs\/platform-express@12\.1\.2, which pnpm-lock\.yaml no longer resolves/,
    );
  });

  it('is stale when it does not change what Nest resolves, and says so', () => {
    const messages = messagesWith((inputs, lock) => {
      withException(inputs, lock, { resolved: '2.4.0' });
    });

    assert.equal(messages.length, 1);
    assert.match(
      messages[0] ?? '',
      /does not change what @nestjs\/platform-express@12\.1\.2 resolves multer to/,
    );
  });

  // Break caught: only some of the parent's snapshots checked, so that one resolution still on the vulnerable version passes.
  it('is stale when only some of the snapshots of the parent hold the version it sets', () => {
    const messages = messagesWith((inputs, lock) => {
      withException(inputs, lock);
      lockOf(lock, 'snapshots')[`${PARENT}(other@1.0.0)`] = { dependencies: { multer: '2.4.0' } };
    });

    assert.equal(messages.length, 1);
    assert.match(messages[0] ?? '', /does not change what/);
  });

  it('says in the problem which advisory it answers and when it goes', () => {
    const inputs = goodInputs();
    const lock = goodLock();
    withException(inputs, lock, { lockfile: false });
    const [problem] = findPolicyProblems({ ...inputs, lockfile: stringify(lock) });
    assert.match(problem?.message ?? '', /GHSA-q7qp-rjg7-q26m/);
    assert.match(problem?.message ?? '', /@nestjs\/platform-express/);
  });
});

// No audit exception is recorded today: AUDIT_EXCEPTIONS is empty (the one there was, picomatch, was removed on 5 December 2026, its advisory having been withdrawn). The mechanism stays,
// for the next advisory with no fix, and is proved here with a recorded exception of the test's own, handed to the policy through `inputs.auditExceptions`.
describe('the audit exception mechanism (none is recorded today)', () => {
  const ADVISORY = 'GHSA-aaaa-bbbb-dddd';
  const PACKAGE = 'example-lib';
  const FIXTURE_EXCEPTIONS: Readonly<Record<string, AuditException>> = {
    [ADVISORY]: {
      package: PACKAGE,
      affectedThrough: '4.0.7',
      why: 'A fixture: an advisory with no fixed release.',
      owner: 'the Product Owner',
      approved: '2030-01-01',
      expires: '2030-01-31',
      removeWhen: `a fixed ${PACKAGE} is published (4.0.8 or later): upgrade what resolves it and delete the entry; and in any case after 31 January 2030, when the Product Owner decides again.`,
    },
  };

  /** Puts the fixture exception in place the way pnpm records it (`auditConfig.ignoreGhsas` in the workspace file), with the package it is about resolved in the lockfile. */
  function withAuditException(
    inputs: PolicyInputs,
    lock: Json,
    options: { ids?: readonly string[]; resolved?: readonly string[]; today?: string } = {},
  ): void {
    const { ids = [ADVISORY], resolved = ['2.3.2', '4.0.7'], today = '2030-01-02' } = options;
    inputs.auditExceptions = FIXTURE_EXCEPTIONS;
    inputs.workspaceYaml = `${GOOD_WORKSPACE}\nauditConfig:\n  ignoreGhsas:\n${ids.map((id) => `    - ${id}`).join('\n')}\n`;
    inputs.today = today;
    for (const version of resolved) {
      lockOf(lock, 'packages')[`${PACKAGE}@${version}`] = { resolution: { integrity: INTEGRITY } };
      lockOf(lock, 'snapshots')[`${PACKAGE}@${version}`] = {};
    }
  }

  /** The messages of the problems found after `change` has edited good inputs. */
  function messagesWith(change: (inputs: PolicyInputs, lock: Json) => void): string[] {
    const inputs = goodInputs();
    const lock = goodLock();
    change(inputs, lock);
    return findPolicyProblems({ ...inputs, lockfile: stringify(lock) }).map(
      (problem) => problem.message,
    );
  }

  // Break caught: the exception refused, so that the advisory can be cleared only by leaving the audit stage red.
  it('is accepted when it is exactly the recorded one, the lockfile still resolves the package and it has not lapsed', () => {
    assert.deepEqual(
      codesWith((inputs, lock) => {
        withAuditException(inputs, lock);
      }),
      [],
    );
  });

  /** What every recorded exception must be: the advisory it answers, its package, an owner, two ISO dates in order and the condition on which it goes. */
  function assertWellFormed(advisory: string, recorded: AuditException): void {
    assert.match(advisory, /^GHSA(-[0-9a-z]{4}){3}$/);
    assert.match(recorded.affectedThrough, /^\d+\.\d+\.\d+$/);
    for (const text of [recorded.package, recorded.owner, recorded.why, recorded.removeWhen])
      assert.ok(text.length > 0, advisory);
    for (const day of [recorded.approved, recorded.expires])
      assert.match(day, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(
      recorded.expires.localeCompare(recorded.approved) > 0,
      'it holds for some days after it is accepted',
    );
  }

  // Break caught: an entry recorded with a date that is no date, no owner, or a last day that is not after the day it was accepted. The real record has nothing to judge today, so the shape is held on
  // the fixture too, and the record's emptiness is stated and not assumed.
  it('records none today, and holds the shape of an entry for the day one is recorded', () => {
    assert.deepEqual(Object.keys(AUDIT_EXCEPTIONS), []);
    for (const [id, recorded] of [
      ...Object.entries(AUDIT_EXCEPTIONS),
      ...Object.entries(FIXTURE_EXCEPTIONS),
    ])
      assertWellFormed(id, recorded);
  });

  // Break caught: an audit setting accepted while nothing is recorded: the empty list read as "the recorded exception", or any list at all.
  const whileNoneIsRecorded: [label: string, yaml: string][] = [
    ['an advisory', `auditConfig:\n  ignoreGhsas:\n    - ${ADVISORY}\n`],
    ['an empty list', 'auditConfig:\n  ignoreGhsas: []\n'],
    ['an empty map', 'auditConfig: {}\n'],
    ['a flag', 'auditConfig:\n  ignoreUnfixable: true\n'],
  ];
  for (const [label, yaml] of whileNoneIsRecorded) {
    it(`refuses ${label} while none is recorded, and says so`, () => {
      const messages = messagesWith((inputs) => {
        inputs.workspaceYaml = `${GOOD_WORKSPACE}\n${yaml}`;
      });
      assert.equal(messages.length, 1, label);
      assert.match(messages[0] ?? '', /pnpm-workspace\.yaml sets auditConfig/);
      assert.match(messages[0] ?? '', /No audit exception is recorded/);
    });
  }

  // Break caught: the policy loosened for the audit in general. Each of these is something other than the recorded exception.
  const notTheException: [label: string, yaml: string][] = [
    ['another advisory', 'auditConfig:\n  ignoreGhsas:\n    - GHSA-aaaa-bbbb-cccc\n'],
    [
      'the recorded one beside another',
      `auditConfig:\n  ignoreGhsas:\n    - ${ADVISORY}\n    - GHSA-aaaa-bbbb-cccc\n`,
    ],
    ['an empty list', 'auditConfig:\n  ignoreGhsas: []\n'],
    ['a list that is not a list', `auditConfig:\n  ignoreGhsas: ${ADVISORY}\n`],
    ['a list of other things', 'auditConfig:\n  ignoreGhsas:\n    - 7\n'],
    ['an advisory by its CVE', 'auditConfig:\n  ignoreCves:\n    - CVE-2026-0001\n'],
    [
      'the recorded one with every unfixable advisory',
      `auditConfig:\n  ignoreGhsas:\n    - ${ADVISORY}\n  ignoreUnfixable: true\n`,
    ],
    ['nothing but a flag', 'auditConfig:\n  ignoreUnfixable: true\n'],
    ['a setting that is not a map', 'auditConfig: true\n'],
  ];
  for (const [label, yaml] of notTheException) {
    it(`refuses ${label}`, () => {
      assert.ok(
        codesWith((inputs, lock) => {
          withAuditException(inputs, lock);
          inputs.workspaceYaml = `${GOOD_WORKSPACE}\n${yaml}`;
        }).includes('FORBIDDEN_SETTING'),
        label,
      );
    });
  }

  // Break caught: the exception honoured wherever a setting can be written, which would let a manifest or the lockfile quiet the audit.
  it('is allowed in the workspace file only: a manifest, a settings map or the lockfile may not hold it', () => {
    const recorded = { ignoreGhsas: [ADVISORY] };
    for (const path of ['package.json', 'apps/a/package.json']) {
      assert.ok(
        codesWith((inputs, lock) => {
          withAuditException(inputs, lock);
          packageJson(inputs, path).auditConfig = recorded;
        }).includes('FORBIDDEN_SETTING'),
        `${path}: auditConfig`,
      );
      assert.ok(
        codesWith((inputs, lock) => {
          withAuditException(inputs, lock);
          packageJson(inputs, path).pnpm = { auditConfig: recorded };
        }).includes('FORBIDDEN_SETTING'),
        `${path}: pnpm.auditConfig`,
      );
    }
    assert.ok(
      codesWith((inputs, lock) => {
        withAuditException(inputs, lock);
        lock.auditConfig = recorded;
      }).includes('FORBIDDEN_SETTING'),
      'lockfile auditConfig',
    );
    assert.ok(
      codesWith((inputs, lock) => {
        withAuditException(inputs, lock);
        lock.settings = { ...(lock.settings as Json), auditConfig: recorded };
      }).includes('FORBIDDEN_SETTING'),
      'lockfile settings.auditConfig',
    );
  });

  // Break caught: the exception that never ends, which is what "time-bounded" is for.
  it('holds through its last day and has lapsed the day after, and says so', () => {
    assert.deepEqual(
      codesWith((inputs, lock) => {
        withAuditException(inputs, lock, { today: '2030-01-31' });
      }),
      [],
    );
    const messages = messagesWith((inputs, lock) => {
      withAuditException(inputs, lock, { today: '2030-02-01' });
    });
    assert.equal(messages.length, 1);
    assert.match(messages[0] ?? '', new RegExp(`audit exception for ${ADVISORY}`));
    assert.match(messages[0] ?? '', /lapsed after 2030-01-31/);
    assert.match(messages[0] ?? '', /accepted by the Product Owner on 2030-01-01/);
    assert.deepEqual(
      codesWith((inputs, lock) => {
        withAuditException(inputs, lock, { today: '2031-06-01' });
      }),
      ['STALE_EXCEPTION'],
    );
  });

  // Break caught: an exception that goes stale unseen, after the package was upgraded past the advisory or removed.
  it('is stale when the lockfile resolves no version of the package that the advisory covers, and says so', () => {
    for (const resolved of [['4.0.8'], ['4.1.0', '5.0.0'], ['4.0.8', '5.0.0'], []]) {
      const messages = messagesWith((inputs, lock) => {
        withAuditException(inputs, lock, { resolved });
      });
      assert.equal(messages.length, 1, JSON.stringify(resolved));
      assert.match(messages[0] ?? '', new RegExp(`${PACKAGE} up to 4\\.0\\.7`));
      assert.match(messages[0] ?? '', /applies to nothing/);
    }
    assert.match(
      messagesWith((inputs, lock) => {
        withAuditException(inputs, lock, { resolved: [] });
      })[0] ?? '',
      /resolves no such package/,
    );
  });

  it('is not stale while any version at or below the highest the advisory covers is resolved', () => {
    for (const resolved of [['2.3.2'], ['4.0.7'], ['2.3.2', '4.0.8'], ['4.0.0', '4.0.7']]) {
      assert.deepEqual(
        codesWith((inputs, lock) => {
          withAuditException(inputs, lock, { resolved });
        }),
        [],
        JSON.stringify(resolved),
      );
    }
  });

  it('is judged only when the workspace file records it', () => {
    assert.deepEqual(
      codesWith((inputs) => {
        inputs.auditExceptions = FIXTURE_EXCEPTIONS;
        inputs.today = '2040-01-01';
      }),
      [],
    );
  });
});

describe('this repository', () => {
  const inputs = readPolicyInputs(root);

  // Never write a check that passes when it has nothing to check.
  it('has the manifests, the workspace file and the lockfile this policy is about', () => {
    assert.deepEqual(Object.keys(inputs.packageJsons).toSorted(), [
      'apps/api/package.json',
      'apps/ops-web/package.json',
      'e2e/package.json',
      'package.json',
      'packages/api-client/package.json',
    ]);
    const lock: unknown = parse(inputs.lockfile);
    assert.ok(typeof lock === 'object' && lock !== null && 'packages' in lock);
    const packages = (lock as { packages: Json }).packages;
    assert.ok(Object.keys(packages).length > 100, 'the lockfile resolves many packages');
    const count = Object.values(inputs.packageJsons).reduce<number>(
      (sum, json) =>
        sum +
        ['dependencies', 'devDependencies'].reduce(
          (inner, field) =>
            inner + Object.keys((json as Record<string, Json | undefined>)[field] ?? {}).length,
          0,
        ),
      0,
    );
    assert.ok(count > 30, 'the manifests declare dependencies');
    assert.ok(inputs.workspaceYaml.includes('allowBuilds'));
  });

  it('keeps the dependency policy', () => {
    assert.deepEqual(findPolicyProblems(inputs), []);
  });

  // The workspace file and the policy say the same: an audit exception removed from one and left in the other would be a setting nobody remembers.
  it('records the audit exceptions the policy knows, and no other audit setting', () => {
    const workspace = parse(inputs.workspaceYaml) as { auditConfig?: Json };
    const configured = workspace.auditConfig?.ignoreGhsas;
    assert.deepEqual(
      [...((configured as string[] | undefined) ?? [])].toSorted(),
      Object.keys(AUDIT_EXCEPTIONS).toSorted(),
    );
    assert.deepEqual(
      Object.keys(workspace.auditConfig ?? {}),
      Object.keys(AUDIT_EXCEPTIONS).length === 0 ? [] : ['ignoreGhsas'],
    );
  });

  it('declares only dependencies that the lockfile locked from the same exact specifier', () => {
    const lock = parse(inputs.lockfile) as {
      importers: Record<string, Record<string, Record<string, { specifier: string }>>>;
    };
    for (const [path, json] of Object.entries(inputs.packageJsons)) {
      const importer = path === 'package.json' ? '.' : path.replace(/\/package\.json$/, '');
      for (const field of ['dependencies', 'devDependencies', 'optionalDependencies']) {
        const declared = (json as Record<string, Record<string, string> | undefined>)[field] ?? {};
        const locked = lock.importers[importer]?.[field] ?? {};
        assert.deepEqual(
          Object.fromEntries(
            Object.entries(locked).map(([name, entry]) => [name, entry.specifier]),
          ),
          declared,
          `${importer} ${field}`,
        );
      }
    }
  });

  it('is read from the files of the checkout, not from a copy', () => {
    assert.equal(inputs.lockfile, readFileSync(resolve(root, 'pnpm-lock.yaml'), 'utf8'));
  });
});
