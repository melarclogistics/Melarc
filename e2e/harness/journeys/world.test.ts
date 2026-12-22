import { describe, expect, it } from 'vitest';

import { administratorsOf, introduce, type PersonState, type World } from './world.ts';

/**
 * Who makes the officers of a journey (SLICE-002, E6.0). The staff journeys are one story told in order, and the standing journey retires the two bootstrap administrators against their two successors, so a journey after it
 * that signs in as the bootstrap pair is refused for ever (run 51083283528): `administratorsOf` names the pair that can sign in now.
 */
function aWorld(): World {
  const people = new Map<string, PersonState>();
  const world = {
    people,
    retired: new Set<string>(),
    person(key: string): PersonState {
      const found = people.get(key);
      if (found === undefined) throw new Error(`The journeys have not made ${key} yet.`);
      return found;
    },
  } as unknown as World;
  introduce(world, 'ada', 'Ada Admin');
  introduce(world, 'bola', 'Bola Admin');
  return world;
}

describe('the administrators who can sign in', () => {
  // Break caught: the delivery prelude of a run that reaches it after the retirement, signing in as the retired pair.
  it('are the bootstrap pair until they are retired, and then their two successors', () => {
    const world = aWorld();
    expect(administratorsOf(world).map((each) => each.person.workEmail)).toEqual([
      'ada@melarc.example',
      'bola@melarc.example',
    ]);
    introduce(world, 'tess.admin', 'Tess Admin');
    introduce(world, 'uri.admin', 'Uri Admin');
    // The successors are made but the pair is not retired yet: nothing moves.
    expect(administratorsOf(world)[0].person.workEmail).toBe('ada@melarc.example');
    world.retired.add('ada');
    world.retired.add('bola');
    expect(administratorsOf(world).map((each) => each.person.workEmail)).toEqual([
      'tess.admin@melarc.example',
      'uri.admin@melarc.example',
    ]);
  });

  // A run of the delivery journeys alone retires nobody, and finds the pair it always found.
  it('are the bootstrap pair in a run that retires nobody', () => {
    expect(administratorsOf(aWorld())[1].person.workEmail).toBe('bola@melarc.example');
  });

  // Break caught: a retired pair with no successors named as if the run could go on, which would fail later and far from the cause.
  it('says so when the pair is retired and the successors were never made', () => {
    const world = aWorld();
    world.retired.add('ada');
    expect(() => administratorsOf(world)).toThrow(/have not made tess\.admin yet/);
  });
});
