/** Repeat a word. */
export function repeat(word: string, times: number = 2): string {
  return Array.from({ length: times }, () => word).join(' ');
}

type Shape = { kind: 'circle' | 'square'; size: number };
/** Area of a shape. */
export function area({ kind, size }: Shape): number {
  return kind === 'circle' ? Math.round(Math.PI * size * size) : size * size;
}
