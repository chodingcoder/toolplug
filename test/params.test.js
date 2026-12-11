import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeFunction, inputSchema, schemaType, parseParams, coerce, findDeclaration } from '../src/params.js';

const src = `
/**
 * Find an order by its number.
 * @param {string} number  The order number, like A-1001
 * @param {number} [days=30]  How far back to look
 */
export async function findOrder(number, days = 30) {}

/** Add two numbers. */
export const add = (a: number, b: number): number => a + b;

/**
 * Weather for a city.
 * @param {object} o
 * @param {string} o.city  City name
 */
export function weather({ city, units = 'metric' }: { city: string; units?: 'metric' | 'imperial' }) {}

export const shout = s => s.toUpperCase();

export function tag(tags: string[], dry = false) {}

export function hello(name = 'world') {}

export function many(first, ...rest) {}

const notDeclared = add(1, 2);
`;

test('JSDoc description and parameters', () => {
  const d = describeFunction(src, 'findOrder', () => {});
  assert.equal(d.description, 'Find an order by its number.');
  assert.equal(d.style, 'positional');
  const s = inputSchema(d.params);
  assert.deepEqual(s.required, ['number']);
  assert.equal(s.properties.number.type, 'string');
  assert.equal(s.properties.number.description, 'The order number, like A-1001');
  assert.equal(s.properties.days.type, 'number', 'the JSDoc type wins over the type guessed from the default');
  assert.equal(s.properties.days.default, 30);
});

test('TypeScript types', () => {
  const s = inputSchema(describeFunction(src, 'add', () => {}).params);
  assert.equal(s.properties.a.type, 'number');
  assert.deepEqual(s.required, ['a', 'b']);
  const t = inputSchema(describeFunction(src, 'tag', () => {}).params);
  assert.deepEqual(t.properties.tags, { type: 'array', items: { type: 'string' } });
  assert.equal(t.properties.dry.type, 'boolean');
  assert.deepEqual(t.required, ['tags']);
});

test('one destructured object parameter becomes named arguments', () => {
  const d = describeFunction(src, 'weather', () => {});
  assert.equal(d.style, 'object');
  const s = inputSchema(d.params);
  assert.deepEqual(s.required, ['city']);
  assert.deepEqual(s.properties.units.enum, ['metric', 'imperial']);
  assert.equal(s.properties.units.default, 'metric');
  assert.equal(s.properties.city.description, 'City name');
});

test('untyped parameters are strings; defaults give a type', () => {
  const s = inputSchema(describeFunction(src, 'shout', () => {}).params);
  assert.equal(s.properties.s.type, 'string');
  const h = inputSchema(describeFunction(src, 'hello', () => {}).params);
  assert.equal(h.properties.name.default, 'world');
  assert.equal(h.required, undefined);
});

test('rest parameters are arrays', () => {
  const d = describeFunction(src, 'many', () => {});
  const rest = d.params.find((p) => p.name === 'rest');
  assert.ok(rest?.rest);
  assert.equal(inputSchema(d.params).properties.rest.type, 'array');
});

test('a call is not mistaken for a declaration', () => {
  assert.equal(findDeclaration(src, 'notDeclared'), null);
});

test('falls back to the function itself when the source has no declaration', () => {
  function local(x, y = 2) {}
  const d = describeFunction('', 'local', local);
  assert.deepEqual(d.params.map((p) => p.name), ['x', 'y']);
});

test('schemaType', () => {
  assert.deepEqual(schemaType('string'), { type: 'string' });
  assert.deepEqual(schemaType("'a' | 'b'"), { type: 'string', enum: ['a', 'b'] });
  assert.deepEqual(schemaType('Array<number>'), { type: 'array', items: 'number' });
  assert.deepEqual(schemaType('Record<string, number>'), { type: 'object' });
});

test('parseParams handles defaults with commas and arrows', () => {
  const r = parseParams("a = [1, 2], b = (x) => x, c = 'x,y'");
  assert.deepEqual(r.params.map((p) => p.name), ['a', 'b', 'c']);
});

test('coerce turns text into the declared type', () => {
  assert.equal(coerce({ name: 'n', type: 'number' }, '42'), 42);
  assert.equal(coerce({ name: 'n', type: 'integer' }, '7'), 7);
  assert.equal(coerce({ name: 'b', type: 'boolean' }, 'true'), true);
  assert.deepEqual(coerce({ name: 'a', type: 'array' }, '[1,2]'), [1, 2]);
  assert.equal(coerce({ name: 's', type: 'string' }, 5), '5');
});

test('TypeScript type names declared in the same file are looked up', () => {
  const ts = `
type Units = 'metric' | 'imperial';
export interface Place { city: string; country?: string }
type Shape = {
  kind: 'circle' | 'square';
  size: number;
};
export function forecast(units: Units, days: number) {}
export function where({ city, country }: Place) {}
export function area({ kind, size }: Shape) {}
`;
  const f = inputSchema(describeFunction(ts, 'forecast', () => {}).params);
  assert.deepEqual(f.properties.units.enum, ['metric', 'imperial']);
  const w = inputSchema(describeFunction(ts, 'where', () => {}).params);
  assert.deepEqual(w.required, ['city']);
  const a = inputSchema(describeFunction(ts, 'area', () => {}).params);
  assert.deepEqual(a.properties.kind.enum, ['circle', 'square']);
  assert.equal(a.properties.size.type, 'number');
});
