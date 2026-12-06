import { AsyncLocalStorage } from "node:async_hooks";

/*
 * Work a request starts but shouldn't fail on: notifying other users, translating. Amplify
 * runs the server on Lambda, which freezes once the response is sent, so the request
 * handler waits for this work before it responds (server/index.ts).
 */

const pending = new AsyncLocalStorage<Promise<unknown>[]>();

/** Runs `work` alongside the request; errors are logged, never thrown. */
export function defer(work: () => Promise<unknown>, label = "Background work") {
  const task = work().catch((error: unknown) => console.error(`${label} failed`, error));
  const list = pending.getStore();
  if (list) list.push(task);
}

/** Runs `handler` and then waits for whatever it deferred. */
export async function withDeferred<T>(handler: () => Promise<T>): Promise<T> {
  const list: Promise<unknown>[] = [];
  return pending.run(list, async () => {
    try {
      return await handler();
    } finally {
      // Deferred work can defer more; drain until quiet.
      while (list.length > 0) await Promise.all(list.splice(0));
    }
  });
}
