// What is worked out once per rendering of the page and asked for often: on
// every paint, on every move of the pointer.

/**
 * `work`, remembering its last result: calls with the same arguments as the
 * call before (compared as `Object.is` does) get that result again. The
 * arguments and the result stay in memory until a call with others; callers
 * share the result and must not change it.
 */
export function memoLast<A extends unknown[], R>(work: (...args: A) => R): (...args: A) => R {
  let last: { args: A; result: R } | null = null;
  return (...args) => {
    const known = last !== null && last.args.length === args.length && last.args.every((arg, i) => Object.is(arg, args[i]));
    if (!known) last = { args, result: work(...args) };
    return last!.result;
  };
}

/** `work`, remembering its result for every key it was called with, for as long as the app runs: for few keys, whose results never change. */
export function memoEach<K, R>(work: (key: K) => R): (key: K) => R {
  const results = new Map<K, R>();
  return (key) => {
    if (!results.has(key)) results.set(key, work(key));
    return results.get(key)!;
  };
}
