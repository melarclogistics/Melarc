/**
 * The dependency policy, held to the files that state it: package.json of the root and of every workspace package,
 * pnpm-workspace.yaml and pnpm-lock.yaml. Nothing is installed or downloaded.
 *
 *   - every dependency is an exact version (or `workspace:*` for a package of this repository): no range, tag,
 *     alias, git URL, tarball URL, `file:` or `link:`, so what runs is what was reviewed and a lockfile refresh
 *     cannot move it;
 *   - nothing rewrites what the lockfile resolves or what the install does: no overrides, resolutions, patches,
 *     package extensions or pnpmfile, in package.json files, pnpm-workspace.yaml, the lockfile or on disk, except a recorded
 *     exception (OVERRIDE_EXCEPTIONS): an exact selector and an exact version, in pnpm-workspace.yaml and the lockfile alone,
 *     which is itself a finding once it is stale; none is recorded today, so any override is a finding;
 *   - the audit's own settings are no way round it: `auditConfig` in pnpm-workspace.yaml may hold only a recorded, time-bounded audit exception
 *     (AUDIT_EXCEPTIONS: the advisory, its reason, its owner and the day it lapses), which is itself a finding once it has lapsed or applies to nothing;
 *     none is recorded today, so any `auditConfig` is a finding;
 *   - dependency build scripts run only when approved, and none is: `allowBuilds` may hold `false` values only;
 *   - the lockfile resolves every package from the registry, with an integrity hash: no git, tarball URL, `file:`
 *     or directory source, and a `link:` only to a package of this workspace.
 *
 * The Node.js and pnpm pins and the CI install are held by workspace-pins.ts, not here.
 */

import { existsSync, readFileSync } from 'node:fs';
import { join, posix } from 'node:path';

import { parse } from 'yaml';

import { isRecord } from './workflow-shapes.ts';
import { workspaceDirectories } from './test-inventory.ts';

export type PolicyProblemCode =
  | 'SPECIFIER_NOT_EXACT'
  | 'FORBIDDEN_SETTING'
  | 'STALE_EXCEPTION'
  | 'BUILD_ALLOWED'
  | 'CUSTOMISATION_FILE'
  | 'LOCK_UNREADABLE'
  | 'LOCK_SOURCE'
  | 'LOCK_LINK';

export interface PolicyProblem {
  code: PolicyProblemCode;
  message: string;
}

export interface PolicyInputs {
  /** The parsed package.json of the root and of every workspace package, by path (`apps/api/package.json`). */
  packageJsons: Readonly<Record<string, unknown>>;
  workspaceYaml: string;
  lockfile: string;
  /** The folders of the workspace packages (`apps/api`). */
  workspaceDirectories: readonly string[];
  /** Which of the customisation files exist in the repository root. */
  customisationFiles: readonly string[];
  /** The day the policy is judged on, `YYYY-MM-DD` (UTC), so that the lapse of an audit exception can be tested. */
  today: string;
  /** The audit exceptions the policy allows: the recorded ones (AUDIT_EXCEPTIONS) when absent. Only a test names others, to keep the mechanism proved while none is recorded. */
  auditExceptions?: Readonly<Record<string, AuditException>>;
  /** The override exceptions the policy allows: the recorded ones (OVERRIDE_EXCEPTIONS) when absent. Only a test names others, to keep the mechanism proved while none is recorded. */
  overrideExceptions?: Readonly<Record<string, OverrideException>>;
}

/**
 * The overrides the policy allows, and why; none is recorded today (the one there was, multer under @nestjs/platform-express, was removed
 * on 11 December 2026 when 12.6.3 supplied multer 2.5.0). An override rewrites what the lockfile resolves, so each is a reviewed exception: the exact
 * selector and the exact version, nothing wider, in `pnpm-workspace.yaml` and the lockfile only, with the advisory it answers and the
 * condition on which it goes. `findPolicyProblems` refuses any other override, and refuses a recorded one when it has gone stale.
 */
export interface OverrideException {
  /** The dependency the override sets. */
  readonly dependency: string;
  /** What it sets it to: an exact version. */
  readonly version: string;
  /** `name@version` of the parent the selector names; the lockfile must still resolve it, or the exception is stale. */
  readonly parent: string;
  readonly advisory: string;
  readonly why: string;
  readonly removeWhen: string;
}

export const OVERRIDE_EXCEPTIONS: Readonly<Record<string, OverrideException>> = {};

/**
 * The audit exceptions the policy allows, and why; none is recorded today. The dependency audit (`pnpm audit --audit-level high`, a required job that runs on every run) fails on a high advisory, and the
 * engineering standards (section 3.3) let one through only as a fix or an explicit, time-bounded exception with its reason and owner. An advisory with no fixed release has no
 * fix, so the exception is the way: it is recorded here and in `pnpm-workspace.yaml` (`auditConfig.ignoreGhsas`), the exact advisory and nothing wider. `findPolicyProblems`
 * refuses any other audit setting (every one while none is recorded), and refuses a recorded one when it has lapsed (the day after `expires`) or applies to nothing (the lockfile resolves no version of the package
 * at or below `affectedThrough`). What it cannot see is a fixed release being published: the audit says nothing of an advisory it ignores, so the date is the bound.
 */
export interface AuditException {
  /** The package the advisory is about. */
  readonly package: string;
  /** The highest version the advisory covers (an exact version): the lockfile must still resolve one at or below it, or the exception applies to nothing. */
  readonly affectedThrough: string;
  readonly why: string;
  /** Who accepted the risk, the day they did, and the last day the exception holds (ISO dates). */
  readonly owner: string;
  readonly approved: string;
  readonly expires: string;
  readonly removeWhen: string;
}

/**
 * None is recorded. The one there was (picomatch, GHSA-fc5q-39xc-vjpf: accepted on 17 November 2026, to lapse on 17 December) was removed on 5 December 2026 at the Product Owner's
 * decision, because GitHub withdrew the advisory on 18 November as not a security issue and `pnpm audit --audit-level high` passes without the exception. Git has the entry.
 */
export const AUDIT_EXCEPTIONS: Readonly<Record<string, AuditException>> = {};

/** pnpm's customisation files: code or patches that change what an install does. */
export const CUSTOMISATION_FILES: readonly string[] = [
  '.pnpmfile.cjs',
  '.pnpmfile.mjs',
  'pnpmfile.cjs',
  'pnpmfile.mjs',
  'patches',
];

const DEPENDENCY_FIELDS = [
  'dependencies',
  'devDependencies',
  'optionalDependencies',
  'peerDependencies',
];
/** Settings that rewrite what is resolved, or what an install does, wherever they are written. */
const FORBIDDEN_KEYS: ReadonlySet<string> = new Set([
  'overrides',
  'auditConfig',
  'resolutions',
  'patchedDependencies',
  'packageExtensions',
  'pnpmfile',
  'globalPnpmfile',
  'pnpmfileChecksum',
  'packageExtensionsChecksum',
]);

const SEMVER = String.raw`\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?`;
const EXACT_VERSION = new RegExp(`^${SEMVER}$`);
/** A lockfile entry key: `name@version`, a snapshot's also followed by the peers it was resolved with. */
const PACKAGE_KEY = new RegExp(`^(?:@[^/@]+/)?[^/@]+@${SEMVER}$`);
const SNAPSHOT_KEY = new RegExp(`^(?:@[^/@]+/)?[^/@]+@${SEMVER}(?:\\(.*\\))?$`);
const INTEGRITY = /^sha(?:256|384|512)-\S+$/;
const WORKSPACE = 'workspace:*';

const exact = (specifier: unknown): boolean =>
  typeof specifier === 'string' && (EXACT_VERSION.test(specifier) || specifier === WORKSPACE);

/**
 * The places where a document keeps settings: its top level and the maps that package.json (`pnpm`, `config`) and
 * the lockfile (`settings`) put them in. The maps of dependencies are not searched: a package may be named
 * `overrides`.
 */
const SETTING_MAPS = ['pnpm', 'config', 'settings'];

/**
 * Whether `value` is the recorded exception and nothing else: the same selectors and the same exact versions, no more and no fewer. A range,
 * another selector, the same selector beside another override, or an empty map are not.
 */
function isRecordedException(
  value: unknown,
  exceptions: Readonly<Record<string, OverrideException>>,
): boolean {
  if (!isRecord(value)) return false;
  const recorded = Object.entries(exceptions);
  const given = Object.keys(value);
  return (
    recorded.length > 0 &&
    given.length === recorded.length &&
    recorded.every(([selector, exception]) => value[selector] === exception.version)
  );
}

/**
 * Whether `value` is the recorded audit exception and nothing else: `ignoreGhsas` alone, holding the advisories of `exceptions` (AUDIT_EXCEPTIONS), no more and no fewer. Another list
 * (`ignoreCves`), a flag (`ignoreUnfixable`), another advisory, the same one beside another, or an empty list are not. While none is recorded nothing is, the empty list included.
 */
function isRecordedAuditConfig(
  value: unknown,
  exceptions: Readonly<Record<string, AuditException>>,
): boolean {
  if (!isRecord(value)) return false;
  const given = Object.keys(value);
  const ids = value.ignoreGhsas;
  const recorded = Object.keys(exceptions).toSorted();
  if (recorded.length === 0) return false;
  if (given.length !== 1 || given[0] !== 'ignoreGhsas' || !Array.isArray(ids)) return false;
  const listed = ids.filter((id): id is string => typeof id === 'string').toSorted();
  return (
    listed.length === ids.length &&
    listed.length === recorded.length &&
    listed.every((id, index) => id === recorded[index])
  );
}

/** The two settings a file may hold in their recorded form, and only at its top level: the others are forbidden wherever they are written. */
interface AllowedSettings {
  readonly overrides?: boolean;
  readonly auditConfig?: boolean;
}

/** What the refusal of an `auditConfig` in the workspace file adds: which audit setting would be allowed, or that none is. */
function auditSettingAdvice(exceptions: Readonly<Record<string, AuditException>>): string {
  const recorded = Object.keys(exceptions);
  return recorded.length === 0
    ? ' No audit exception is recorded (AUDIT_EXCEPTIONS is empty): fix the finding, or record the exception there first, with its advisory, reason, owner and last day.'
    : ` The one audit setting allowed is ignoreGhsas holding the recorded exception (${recorded.join(', ')}), written exactly and alone.`;
}

/**
 * `allowed` is for the files that hold pnpm's settings, and for their top level only: `pnpm-workspace.yaml` may hold the recorded override and the recorded audit exception, and
 * the lockfile the recorded override. A manifest, `pnpm.overrides`, `config.overrides`, `pnpm.auditConfig` or the lockfile's `settings.overrides` may not hold even those.
 */
function forbiddenSettings(
  where: string,
  document: unknown,
  allowed: AllowedSettings = {},
  exceptions: Readonly<Record<string, AuditException>> = AUDIT_EXCEPTIONS,
  overrides: Readonly<Record<string, OverrideException>> = OVERRIDE_EXCEPTIONS,
): PolicyProblem[] {
  if (!isRecord(document)) return [];
  const maps: [prefix: string, map: unknown][] = [
    ['', document],
    ...SETTING_MAPS.map((name): [string, unknown] => [`${name}.`, document[name]]),
  ];
  return maps.flatMap(([prefix, map]) => {
    const settings = isRecord(map) ? map : {};
    const topLevel = prefix === '';
    return Object.keys(settings)
      .filter((key) => FORBIDDEN_KEYS.has(key))
      .filter(
        (key) =>
          !(
            topLevel &&
            ((key === 'overrides' &&
              allowed.overrides === true &&
              isRecordedException(settings[key], overrides)) ||
              (key === 'auditConfig' &&
                allowed.auditConfig === true &&
                isRecordedAuditConfig(settings[key], exceptions)))
          ),
      )
      .map((key) => ({
        code: 'FORBIDDEN_SETTING' as const,
        message:
          `${where} sets ${prefix}${key}: nothing may rewrite what is resolved or what an install does.` +
          (topLevel && key === 'overrides' && allowed.overrides === true
            ? Object.keys(overrides).length === 0
              ? ' No override is recorded (OVERRIDE_EXCEPTIONS is empty): resolve the finding another way, or record the exception there first, with its advisory and the condition on which it goes.'
              : ` The one override allowed is the recorded exception (${Object.keys(overrides).join(', ')}), written exactly and alone.`
            : '') +
          (topLevel && key === 'auditConfig' && allowed.auditConfig === true
            ? auditSettingAdvice(exceptions)
            : ''),
      }));
  });
}

/**
 * The recorded exception must still be doing its job. It is stale when only one of the two files records it, when the lockfile no longer
 * resolves the parent it names (Nest was upgraded and the selector matches nothing), or when the snapshots of that parent do not hold the
 * version it sets. A stale exception is a finding, so that it is removed or reviewed when the thing it answers moves, and does not stay as
 * an override nobody remembers.
 */
function exceptionProblems(
  workspaceYaml: string,
  lockfileText: string,
  overrides: Readonly<Record<string, OverrideException>>,
): PolicyProblem[] {
  const workspace: unknown = parse(workspaceYaml);
  const lock: unknown = parse(lockfileText);
  const inWorkspace = isRecord(workspace) && isRecordedException(workspace.overrides, overrides);
  const inLock = isRecord(lock) && isRecordedException(lock.overrides, overrides);
  if (!inWorkspace && !inLock) return [];

  const problems: PolicyProblem[] = [];
  const selectors = Object.keys(overrides).join(', ');
  const advisories = Object.values(overrides)
    .map((exception) => exception.advisory)
    .join(', ');
  if (inWorkspace !== inLock) {
    problems.push({
      code: 'STALE_EXCEPTION',
      message: `${inWorkspace ? 'pnpm-workspace.yaml' : 'pnpm-lock.yaml'} records the exception ${selectors} (${advisories}) and ${inWorkspace ? 'pnpm-lock.yaml' : 'pnpm-workspace.yaml'} does not: run pnpm install so that they agree.`,
    });
  }

  const packages = isRecord(lock) && isRecord(lock.packages) ? lock.packages : {};
  const snapshots = isRecord(lock) && isRecord(lock.snapshots) ? lock.snapshots : {};
  for (const [selector, exception] of Object.entries(overrides)) {
    if (!(exception.parent in packages)) {
      problems.push({
        code: 'STALE_EXCEPTION',
        message: `The exception ${selector} (${exception.advisory}) names ${exception.parent}, which pnpm-lock.yaml no longer resolves, so it applies to nothing. Remove it when ${exception.removeWhen}`,
      });
      continue;
    }
    const parents = Object.entries(snapshots).filter(
      ([key]) => key === exception.parent || key.startsWith(`${exception.parent}(`),
    );
    const unchanged = parents.filter(
      ([, snapshot]) =>
        !(
          isRecord(snapshot) &&
          isRecord(snapshot.dependencies) &&
          snapshot.dependencies[exception.dependency] === exception.version
        ),
    );
    if (parents.length === 0 || unchanged.length > 0) {
      problems.push({
        code: 'STALE_EXCEPTION',
        message: `The exception ${selector} (${exception.advisory}) does not change what ${exception.parent} resolves ${exception.dependency} to in pnpm-lock.yaml: run pnpm install. Remove it when ${exception.removeWhen}`,
      });
    }
  }
  return problems;
}

/** The exact registry versions of `name` that the lockfile's packages resolve (`name@1.2.3` keys), in the order the lockfile lists them. */
function resolvedVersions(packages: Record<string, unknown>, name: string): string[] {
  return Object.keys(packages)
    .filter((key) => key.startsWith(`${name}@`))
    .map((key) => key.slice(name.length + 1))
    .filter((version) => EXACT_VERSION.test(version));
}

/** `major.minor.patch` of an exact version, a prerelease or build suffix left out. */
const triple = (version: string): [number, number, number] => {
  const [major = 0, minor = 0, patch = 0] = (version.split(/[-+]/)[0] ?? '').split('.').map(Number);
  return [major, minor, patch];
};

/** Whether `version` is `ceiling` or lower. */
function atMost(version: string, ceiling: string): boolean {
  const [low, high] = [triple(version), triple(ceiling)];
  for (let part = 0; part < 3; part += 1) {
    const [a = 0, b = 0] = [low[part], high[part]];
    if (a !== b) return a < b;
  }
  return true;
}

/**
 * The recorded audit exception must still be doing its job, judged only when the workspace file records it. It is stale when the day is past the last day it
 * holds, and when the lockfile resolves no version of its package at or below the highest one the advisory covers (the package was upgraded past it, or removed): it
 * applies to nothing. A stale exception is a finding, so that it is removed or decided again by its owner, and does not stay as a setting nobody remembers.
 */
function auditExceptionProblems(
  workspaceYaml: string,
  lockfileText: string,
  today: string,
  exceptions: Readonly<Record<string, AuditException>>,
): PolicyProblem[] {
  const workspace: unknown = parse(workspaceYaml);
  if (!isRecord(workspace) || !isRecordedAuditConfig(workspace.auditConfig, exceptions)) return [];
  const lock: unknown = parse(lockfileText);
  const packages = isRecord(lock) && isRecord(lock.packages) ? lock.packages : {};
  const problems: PolicyProblem[] = [];
  for (const [advisory, exception] of Object.entries(exceptions)) {
    if (today > exception.expires) {
      problems.push({
        code: 'STALE_EXCEPTION',
        message: `The audit exception for ${advisory} (${exception.package}, accepted by ${exception.owner} on ${exception.approved}) lapsed after ${exception.expires}: its owner decides again. Remove it when ${exception.removeWhen}`,
      });
    }
    const resolved = resolvedVersions(packages, exception.package);
    if (!resolved.some((version) => atMost(version, exception.affectedThrough))) {
      problems.push({
        code: 'STALE_EXCEPTION',
        message: `The audit exception for ${advisory} is for ${exception.package} up to ${exception.affectedThrough}, and pnpm-lock.yaml resolves ${resolved.length === 0 ? 'no such package' : resolved.join(', ')}, so it applies to nothing. Remove it when ${exception.removeWhen}`,
      });
    }
  }
  return problems;
}

function specifierProblems(path: string, json: unknown): PolicyProblem[] {
  const problems: PolicyProblem[] = [];
  for (const field of DEPENDENCY_FIELDS) {
    const dependencies = isRecord(json) ? json[field] : undefined;
    if (!isRecord(dependencies)) continue;
    for (const [name, specifier] of Object.entries(dependencies)) {
      if (!exact(specifier)) {
        problems.push({
          code: 'SPECIFIER_NOT_EXACT',
          message: `${path}: ${field}.${name} is ${JSON.stringify(specifier)}; use an exact version such as 1.2.3 (or ${WORKSPACE} for a package of this repository).`,
        });
      }
    }
  }
  return problems;
}

function workspaceProblems(
  yaml: string,
  exceptions: Readonly<Record<string, AuditException>>,
  overrides: Readonly<Record<string, OverrideException>>,
): PolicyProblem[] {
  const workspace: unknown = parse(yaml);
  const problems = forbiddenSettings(
    'pnpm-workspace.yaml',
    workspace,
    { overrides: true, auditConfig: true },
    exceptions,
    overrides,
  );
  const settings = isRecord(workspace) ? workspace : {};

  const allowBuilds = settings.allowBuilds;
  if (allowBuilds !== undefined) {
    const entries = isRecord(allowBuilds) ? Object.entries(allowBuilds) : [['(not a map)', true]];
    for (const [name, allowed] of entries.filter(([, value]) => value !== false)) {
      problems.push({
        code: 'BUILD_ALLOWED',
        message: `pnpm-workspace.yaml allowBuilds lets ${String(name)} run its build script (${JSON.stringify(allowed)}); only false is allowed.`,
      });
    }
  }
  const only = settings.onlyBuiltDependencies;
  if (only !== undefined && !(Array.isArray(only) && only.length === 0)) {
    problems.push({
      code: 'BUILD_ALLOWED',
      message:
        'pnpm-workspace.yaml onlyBuiltDependencies approves build scripts; it must be empty or absent.',
    });
  }
  if (
    settings.dangerouslyAllowAllBuilds !== undefined &&
    settings.dangerouslyAllowAllBuilds !== false
  ) {
    problems.push({
      code: 'BUILD_ALLOWED',
      message: 'pnpm-workspace.yaml dangerouslyAllowAllBuilds approves every build script.',
    });
  }
  return problems;
}

/** Where a `link:` version in an importer leads: relative to that importer's folder, from the repository root. */
const linkTarget = (importer: string, version: string): string =>
  posix.normalize(posix.join(importer, version.slice('link:'.length)));

function importerProblems(
  lock: Record<string, unknown>,
  directories: readonly string[],
): PolicyProblem[] {
  const problems: PolicyProblem[] = [];
  const importers = isRecord(lock.importers) ? lock.importers : {};
  for (const [importer, sections] of Object.entries(importers)) {
    for (const [section, entries] of Object.entries(isRecord(sections) ? sections : {})) {
      if (!isRecord(entries)) continue;
      for (const [name, entry] of Object.entries(entries)) {
        const specifier = isRecord(entry) ? entry.specifier : undefined;
        const version = isRecord(entry) ? entry.version : undefined;
        const where = `pnpm-lock.yaml ${importer} ${section}.${name}`;
        if (!exact(specifier)) {
          problems.push({
            code: 'SPECIFIER_NOT_EXACT',
            message: `${where} was locked from the specifier ${JSON.stringify(specifier)}, which is not an exact version.`,
          });
        }
        if (typeof version !== 'string') {
          problems.push({ code: 'LOCK_SOURCE', message: `${where} has no version.` });
        } else if (version.startsWith('link:')) {
          const target = linkTarget(importer, version);
          if (specifier !== WORKSPACE || !directories.includes(target)) {
            problems.push({
              code: 'LOCK_LINK',
              message: `${where} links to ${target}, which is not a package of this workspace declared as ${WORKSPACE}.`,
            });
          }
        } else if (!EXACT_VERSION.test(version.replace(/\(.*$/, ''))) {
          problems.push({
            code: 'LOCK_SOURCE',
            message: `${where} resolves to ${version}, which is not a registry version.`,
          });
        }
      }
    }
  }
  return problems;
}

function packageProblems(lock: Record<string, unknown>): PolicyProblem[] {
  const problems: PolicyProblem[] = [];
  const packages = isRecord(lock.packages) ? lock.packages : {};
  for (const [key, entry] of Object.entries(packages)) {
    if (!PACKAGE_KEY.test(key)) {
      problems.push({
        code: 'LOCK_SOURCE',
        message: `pnpm-lock.yaml packages: ${key} is not a name and an exact registry version (a git, tarball, file or alias source).`,
      });
    }
    const resolution = isRecord(entry) ? entry.resolution : undefined;
    const keys = isRecord(resolution) ? Object.keys(resolution) : [];
    const integrity = isRecord(resolution) ? resolution.integrity : undefined;
    if (keys.length !== 1 || typeof integrity !== 'string' || !INTEGRITY.test(integrity)) {
      problems.push({
        code: 'LOCK_SOURCE',
        message: `pnpm-lock.yaml packages: ${key} is resolved by ${keys.join(', ') || 'nothing'}; a registry package is resolved by an integrity hash alone.`,
      });
    }
  }
  for (const key of Object.keys(isRecord(lock.snapshots) ? lock.snapshots : {})) {
    if (!SNAPSHOT_KEY.test(key)) {
      problems.push({
        code: 'LOCK_SOURCE',
        message: `pnpm-lock.yaml snapshots: ${key} is not a name and an exact registry version.`,
      });
    }
  }
  return problems;
}

function lockProblems(
  text: string,
  directories: readonly string[],
  overrides: Readonly<Record<string, OverrideException>>,
): PolicyProblem[] {
  const lock: unknown = parse(text);
  const importers = isRecord(lock) && isRecord(lock.importers) ? lock.importers : {};
  const packages = isRecord(lock) && isRecord(lock.packages) ? lock.packages : {};
  if (
    !isRecord(lock) ||
    Object.keys(importers).length === 0 ||
    Object.keys(packages).length === 0
  ) {
    return [
      {
        code: 'LOCK_UNREADABLE',
        message: 'pnpm-lock.yaml has no importers or no packages, so there is nothing to check.',
      },
    ];
  }
  return [
    ...forbiddenSettings('pnpm-lock.yaml', lock, { overrides: true }, AUDIT_EXCEPTIONS, overrides),
    ...importerProblems(lock, directories),
    ...packageProblems(lock),
  ];
}

/** Every way the dependency policy is broken; empty means it holds. */
export function findPolicyProblems(inputs: PolicyInputs): PolicyProblem[] {
  const auditExceptions = inputs.auditExceptions ?? AUDIT_EXCEPTIONS;
  const overrideExceptions = inputs.overrideExceptions ?? OVERRIDE_EXCEPTIONS;
  return [
    ...Object.entries(inputs.packageJsons).flatMap(([path, json]) => [
      ...specifierProblems(path, json),
      ...forbiddenSettings(path, json),
    ]),
    ...workspaceProblems(inputs.workspaceYaml, auditExceptions, overrideExceptions),
    ...lockProblems(inputs.lockfile, inputs.workspaceDirectories, overrideExceptions),
    ...exceptionProblems(inputs.workspaceYaml, inputs.lockfile, overrideExceptions),
    ...auditExceptionProblems(inputs.workspaceYaml, inputs.lockfile, inputs.today, auditExceptions),
    ...inputs.customisationFiles.map((file) => ({
      code: 'CUSTOMISATION_FILE' as const,
      message: `${file} exists in the repository root: it changes what an install does.`,
    })),
  ];
}

/** Reads the policy's sources from a repository root. A missing file is an error, not a pass. */
export function readPolicyInputs(root: string): PolicyInputs {
  const directories = workspaceDirectories(root);
  const packageJsons: Record<string, unknown> = {};
  for (const path of ['package.json', ...directories.map((dir) => `${dir}/package.json`)]) {
    packageJsons[path] = JSON.parse(readFileSync(join(root, path), 'utf8')) as unknown;
  }
  return {
    packageJsons,
    workspaceYaml: readFileSync(join(root, 'pnpm-workspace.yaml'), 'utf8'),
    lockfile: readFileSync(join(root, 'pnpm-lock.yaml'), 'utf8'),
    workspaceDirectories: directories,
    customisationFiles: CUSTOMISATION_FILES.filter((file) => existsSync(join(root, file))),
    today: new Date().toISOString().slice(0, 10),
  };
}
