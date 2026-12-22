import type { StackConnection } from '../connection.ts';
import { Inbox } from '../messages.ts';
import { ADMINISTRATORS, type Person } from '../personas.ts';
import type { Authenticator } from '../totp.ts';
import type { RiderHandset } from './rider-handset.ts';
import type { VendorBrowser } from './vendor-browser.ts';

/**
 * Who the journeys of one run have made, and what each of them holds. The journeys of S0.46 are one story told in order: the two
 * bootstrap administrators first, then the people they create, approve and reset. A journey is a test, a test gets a browser of its own,
 * and nothing is stored in a browser (the Ops Portal keeps nothing in web storage), so what carries from one journey to the next is
 * here, in the memory of the worker that runs them, and it is keyed by the run's database so that a second run never reads the first's.
 *
 * A password is a constant of the run, chosen here and never generated: these accounts exist in a database that is dropped when the
 * run ends, and a failure is easier to read with a password you can see in the source than with one you cannot. It protects nothing real.
 */
export interface PersonState {
  readonly person: Person;
  password: string;
  /** The person's authenticator app, once they have set one up. */
  authenticator?: Authenticator;
  /** The identifier the API gave the profile, once a journey has read it. */
  id?: string;
}

/** The demonstration vendor once its journey has set it up: what its people know, and the one browser it signs in from. */
export interface VendorState {
  readonly identifier: string;
  readonly accountId: string;
  secret: string;
  browser: VendorBrowser;
}

/** A rider of the demonstration whose handset a journey has registered: the number it signs in with, its PIN, and the handset itself. */
export interface RiderState {
  readonly name: string;
  readonly phone: string;
  readonly pin: string;
  /** The identifier the API gave the rider, once a journey has read it from the officer's page. */
  readonly id?: string;
  /** The run the rider was given, once a journey has made one for it (the rider onboarding journey: the run the rider standing journey then starts). */
  readonly runId?: string;
  readonly handset: RiderHandset;
}

export interface World {
  readonly inbox: Inbox;
  readonly people: Map<string, PersonState>;
  person(key: string): PersonState;
  /** Set by the vendor's first journey (rows 10a and 11), and continued by the next (rows 10b, 13 and 15). */
  vendor?: VendorState;
  /** The riders whose handsets the journeys have registered, by a key of the journey's own (`one`: the rider journey's; `two`: the manifest journey's). */
  readonly riders: Map<string, RiderState>;
  /**
   * The people a journey has retired for good (offboarded), by their key: the standing journey retires the two bootstrap administrators against their two successors, and a retired person cannot sign in again, so a journey
   * that comes after it is made by the administrators who can (`administratorsOf`).
   */
  readonly retired: Set<string>;
  /**
   * The hub's day the rider onboarding journey walked or skipped on, `YYYY-MM-DD`, set before it walks. The rider standing journey starts the run made on
   * that day, so it takes the day from here and never reads the clock for one of its own: two readings either side of a midnight once told the two journeys
   * two different days (the hosted run of 6 and 7 December 2026, a Sunday and the Monday after it).
   */
  riderDay?: string;
}

const worlds = new Map<string, World>();

/** The password of a person of the journeys: 12 to 128 characters, spaces allowed, nothing else required (AC-SLICE-000-87). */
const passwordOf = (key: string) => `${key} walks the long way home 2026`;

export function worldOf(stack: StackConnection): World {
  const existing = worlds.get(stack.database.name);
  if (existing !== undefined) return existing;
  if (stack.captureDirectory === undefined) {
    throw new Error('The journeys need the stack of the journeys: it has no capture folder.');
  }
  const people = new Map<string, PersonState>();
  ADMINISTRATORS.forEach((person, at) => {
    people.set(at === 0 ? 'ada' : 'bola', {
      person,
      password: passwordOf(at === 0 ? 'ada' : 'bola'),
    });
  });
  const world: World = {
    inbox: new Inbox(stack.captureDirectory),
    people,
    riders: new Map<string, RiderState>(),
    retired: new Set<string>(),
    person(key) {
      const found = people.get(key);
      if (found === undefined) throw new Error(`The journeys have not made ${key} yet.`);
      return found;
    },
  };
  worlds.set(stack.database.name, world);
  return world;
}

/**
 * The two Platform Admins who can sign in now: **the bootstrap pair** (`ada` and `bola`), until the standing journey retires them against two successors, and then **those two** (`tess.admin` and `uri.admin`). A journey that
 * makes an officer is made by one administrator and approved by the other, and a whole-list run reaches the delivery journeys after the retirement (run 51083283528: the first sign-in of Ada was refused, since an offboarded
 * identity is refused as any wrong password is), while a run of the delivery journeys alone, which makes no retirement, finds the pair it always found.
 */
export function administratorsOf(world: World): readonly [PersonState, PersonState] {
  return [
    world.person(world.retired.has('ada') ? 'tess.admin' : 'ada'),
    world.person(world.retired.has('bola') ? 'uri.admin' : 'bola'),
  ];
}

/** A person a journey is about to make: their name, address and password are fixed by the key. */
export function introduce(world: World, key: string, fullName: string): PersonState {
  const state: PersonState = {
    person: { fullName, workEmail: `${key}@melarc.example` },
    password: passwordOf(key),
  };
  world.people.set(key, state);
  return state;
}
