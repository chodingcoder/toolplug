// Try it: npx toolplug examples/tools.js
// Every exported function becomes a tool. The comment above it tells the AI what it does.

/**
 * Roll dice, like "2d6" or "1d20+3".
 * @param {string} dice  Dice to roll, in NdM+K form
 */
export function roll(dice = '1d6') {
  const m = /^(\d*)d(\d+)([+-]\d+)?$/i.exec(dice.replace(/\s/g, ''));
  if (!m) throw new Error(`"${dice}" is not dice notation; try 2d6 or 1d20+3`);
  const count = Math.min(Number(m[1] || 1), 100);
  const sides = Number(m[2]);
  const rolls = Array.from({ length: count }, () => 1 + Math.floor(Math.random() * sides));
  const total = rolls.reduce((a, b) => a + b, 0) + Number(m[3] || 0);
  return { rolls, total };
}

/**
 * How many days until a date.
 * @param {string} date  A date like 2027-01-01
 */
export function daysUntil(date) {
  const target = new Date(date + 'T00:00:00');
  if (Number.isNaN(target.getTime())) throw new Error(`"${date}" is not a date`);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return Math.round((target.getTime() - today.getTime()) / 86_400_000);
}

/**
 * Convert between temperature units.
 * @param {number} value
 * @param {'C' | 'F'} from  The unit of value
 */
export function convertTemperature(value, from = 'C') {
  return from === 'C' ? `${value}°C = ${((value * 9) / 5 + 32).toFixed(1)}°F` : `${value}°F = ${(((value - 32) * 5) / 9).toFixed(1)}°C`;
}
