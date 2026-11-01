import { readFileSync } from 'fs';
import { describe, expect, it } from 'vitest';
import { genreGroupOf } from '../src/catalog/genre-groups';
import { getRomMagazineMeta } from '../src/data/rom-metadata';

const catalog = JSON.parse(readFileSync('public/roms.json', 'utf8').replace(/^﻿/, '')) as {
  roms: Array<{ name: string; file: string; system: string }>;
};

describe('genre groups', () => {
  it.each([
    ['ACTION', 'action'],
    ['BEAT ’EM UP', 'action'],
    ['RUN AND GUN', 'action'],
    ['SHOOT ’EM UP', 'shooter'],
    ['ACTION RPG', 'rpg'],
    ['CARD RPG', 'rpg'],
    ['SPORTS RPG', 'sports'],
    ['RACING', 'sports'],
    ['FIGHTING', 'fighting'],
    ['PUZZLE', 'puzzle'],
    ['TABLE', 'puzzle'],
    ['COMPILATION', 'compilation'],
    ['ARCHIVE', 'other'],
  ])('maps %s to %s', (genre, group) => {
    expect(genreGroupOf(genre)).toBe(group);
  });

  it('puts every FC game in a named group', () => {
    const ungrouped = catalog.roms
      .filter((rom) => rom.system === 'nes')
      .filter((rom) => genreGroupOf(getRomMagazineMeta(rom).genre) === 'other')
      .map((rom) => rom.name);
    expect(ungrouped).toEqual([]);
  });
});
