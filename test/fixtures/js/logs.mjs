console.log('loading tools...');
/** Logs a lot, then answers. */
export function chatty() {
  console.log('working');
  console.info('still working');
  process.stdout.write('raw write\n');
  return 'done';
}
