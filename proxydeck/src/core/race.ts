// "First good answer wins" for the IP check (unit-tested).

/**
 * Starts every task at once. Resolves with the first success and aborts the rest. Rejects
 * at once with an error `fatal` says is final (a 407 is the proxy's answer, every service
 * would get it), else with the last error when all failed.
 */
export function firstOk<T>(
  tasks: ReadonlyArray<(signal: AbortSignal) => Promise<T>>,
  fatal: (err: unknown) => boolean = () => false,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (!tasks.length) return reject(new Error("Nothing to try"));
    const ctrl = new AbortController();
    let left = tasks.length;
    let done = false;
    const finish = (fn: () => void) => {
      if (done) return;
      done = true;
      ctrl.abort();
      fn();
    };
    for (const task of tasks) {
      let p: Promise<T>;
      try {
        p = task(ctrl.signal);
      } catch (err) {
        p = Promise.reject(err);
      }
      p.then(
        (v) => finish(() => resolve(v)),
        (err: unknown) => {
          if (fatal(err)) return finish(() => reject(err));
          if (--left === 0) finish(() => reject(err));
        },
      );
    }
  });
}
