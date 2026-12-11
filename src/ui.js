// @ts-check
import { createInterface } from 'node:readline';

/**
 * Terminal output: colours only on a TTY without NO_COLOR, a spinner only on a TTY.
 * Everything goes to stderr so stdout stays clean for --json and --dry-run.
 */
export function makeUi({ stream = process.stderr, quiet = false } = {}) {
  const tty = !!(/** @type {any} */ (stream).isTTY) && !process.env.NO_COLOR && process.env.TERM !== 'dumb';
  const c = (/** @type {string} */ code) => (/** @type {string} */ s) => (tty ? `\x1b[${code}m${s}\x1b[0m` : s);
  const color = { dim: c('2'), bold: c('1'), red: c('31'), green: c('32'), yellow: c('33'), blue: c('34'), cyan: c('36'), gray: c('90') };
  /** @type {NodeJS.Timeout | null} */
  let timer = null;
  let spinText = '';
  let spinStart = 0;
  let activity = '';
  const frames = ['◐', '◓', '◑', '◒'];
  let frame = 0;

  const write = (/** @type {string} */ s) => {
    if (!quiet) stream.write(s);
  };
  const clearLine = () => {
    if (tty) write('\r\x1b[2K');
  };
  const render = () => {
    const secs = Math.round((Date.now() - spinStart) / 1000);
    const extra = activity ? color.gray(`  ${activity.slice(0, 60)}`) : '';
    clearLine();
    write(`  ${color.cyan(frames[frame++ % frames.length])} ${spinText} ${color.gray(`${secs}s`)}${extra}`);
  };

  const ui = {
    color,
    tty,
    /** @param {string} s */
    line(s = '') {
      ui.pause();
      write(s + '\n');
      ui.resume();
    },
    /** @param {string} label @param {string} detail */
    ok(label, detail = '') {
      ui.line(`  ${color.green('✓')} ${label.padEnd(20)} ${color.gray(detail)}`);
    },
    /** @param {string} label @param {string} detail */
    warn(label, detail = '') {
      ui.line(`  ${color.yellow('!')} ${label.padEnd(20)} ${detail}`);
    },
    /** @param {string} label @param {string} detail */
    fail(label, detail = '') {
      ui.line(`  ${color.red('✗')} ${label.padEnd(20)} ${detail}`);
    },
    /** @param {string} text */
    spin(text) {
      ui.stop();
      spinText = text;
      spinStart = Date.now();
      activity = '';
      if (!tty || quiet) {
        write(`  … ${text}\n`);
        return;
      }
      render();
      timer = setInterval(render, 120);
    },
    /** @param {string} text */
    activity(text) {
      activity = text;
    },
    stop() {
      if (timer) {
        clearInterval(timer);
        timer = null;
        clearLine();
      }
      spinText = '';
    },
    pause() {
      if (timer) {
        clearInterval(timer);
        timer = null;
        clearLine();
        spinText ||= ' ';
      }
    },
    resume() {
      if (spinText && spinText !== ' ' && tty && !quiet && !timer) {
        timer = setInterval(render, 120);
      }
    },
    elapsed() {
      return Date.now() - spinStart;
    },
  };
  return ui;
}

/**
 * Ask a yes/no question on the terminal. Enter means yes.
 * @param {string} question
 * @returns {Promise<boolean>}
 */
export function confirm(question) {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stderr });
    rl.question(question, (answer) => {
      rl.close();
      resolve(!/^\s*n/i.test(answer));
    });
  });
}
