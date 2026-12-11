/**
 * Add two numbers.
 * @param {number} a
 * @param {number} b
 */
export function add(a, b) {
  return a + b;
}

/**
 * Look up the weather.
 * @param {{ city: string, units?: 'metric' | 'imperial' }} options
 */
export async function weather({ city, units = 'metric' }) {
  return { city, units, temp: 21 };
}

export const shout = (s) => String(s).toUpperCase();

export function fails() {
  throw new Error('this always fails');
}

export function image() {
  return { content: [{ type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' }] };
}

export function _private() {}
export class NotATool {}
export const notAFunction = 42;
