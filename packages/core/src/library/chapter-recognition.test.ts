import { describe, expect, it } from 'vitest';
import { parseChapterNumber } from './chapter-recognition';

// Cases follow Komikku's ChapterRecognition (docs/START_HERE.md, section 3), with invented titles.
const T = 'Example Series';
const num = (name: string, title = T, known?: number) => parseChapterNumber(title, name, known);

describe('parseChapterNumber', () => {
  it('uses a number the source gave, including 0 and the -2 marker', () => {
    expect(num('Anything 99', T, 5)).toBe(5);
    expect(num('Anything 99', T, 0)).toBe(0);
    expect(num('Anything 99', T, -2)).toBe(-2);
  });

  it('treats a negative source number other than -2 as unknown and reads the name', () => {
    expect(num('Ch.7', T, -1)).toBe(7);
  });

  it('reads the Ch. prefix, with or without a space', () => {
    expect(num('Example Series Vol.1 Ch.4: A Title')).toBe(4);
    expect(num('Example Series Vol. 1 Ch. 4: A Title')).toBe(4);
  });

  it('reads decimals and alpha postfixes after Ch.', () => {
    expect(num('Vol.1 Ch.4.1: A Title')).toBe(4.1);
    expect(num('Vol.1 Ch.4.a: A Title')).toBe(4.1);
    expect(num('Vol.1 Ch.4.b: A Title')).toBe(4.2);
    expect(num('Vol.1 Ch.4.extra: A Title')).toBe(4.99);
  });

  it('reads a single number in the name, with decimal, alpha and extra', () => {
    expect(num('Other 567 A Title', 'Other')).toBe(567);
    expect(num('Other 567.1 A Title', 'Other')).toBe(567.1);
    expect(num('Other 567.b A Title', 'Other')).toBe(567.2);
    expect(num('Other 567.extra A Title', 'Other')).toBe(567.99);
  });

  it('maps omake and special to .98 and .97', () => {
    expect(num('Chapter 12 omake')).toBe(12.98);
    expect(num('Chapter 12 special')).toBe(12.97);
  });

  it('removes the series title from the name before looking for numbers', () => {
    expect(num('Ayame 14 1 - The summer of 14', 'Ayame 14')).toBe(1);
    expect(num('Solo 028 Vol. 2', 'Solo')).toBe(28);
    expect(num('Solo 028.a Vol. 2', 'Solo')).toBe(28.1);
  });

  it('skips version and volume tags when several numbers are present', () => {
    expect(num('Hero Punch Ver002 028', 'Hero')).toBe(28);
    expect(num('Hero Punch Ver002 028.4', 'Hero')).toBe(28.4);
    expect(num('Vol.1 Ch.5v.2: Alones')).toBe(5);
    expect(num('Class 011v002: Assembly Time', 'Class')).toBe(11);
    expect(num('Mag Version 195.5', 'Mag')).toBe(195.5);
  });

  it('handles leading zeros, commas and hyphens', () => {
    expect(num('Vol.001 Ch.003: Something')).toBe(3);
    expect(num('Chapter 12,5')).toBe(12.5);
    expect(num('Chapter 7-5')).toBe(7.5);
  });

  it('takes the first number of a name that holds a time', () => {
    expect(num('Fairy 404: 00:00', 'Fairy')).toBe(404);
    expect(num('Ch.1: March 25 (First Day)')).toBe(1);
  });

  it('returns -1 for a name with no number (the caller stores null)', () => {
    expect(num('Foo')).toBe(-1);
    expect(num('')).toBe(-1);
  });

  it('is not confused by an empty series title', () => {
    expect(num('Ch.9', '')).toBe(9);
  });
});
