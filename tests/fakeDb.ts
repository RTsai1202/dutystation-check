// 模擬 Realtime Database：不存 null／空陣列／空物件；本機寫入同步觸發監聽；值沒變不觸發
import { createSyncStore, type SyncDb } from '../syncStore.ts';

const clean = (v: any): any => {
  if (v === null || v === undefined) return undefined;
  if (typeof v !== 'object') return v;
  const entries = Object.entries(v).map(([k, x]) => [k, clean(x)]).filter(([, x]) => x !== undefined);
  if (!entries.length) return undefined;
  if (entries.every(([k]) => /^\d+$/.test(k as string))) {
    const list: any[] = [];
    entries.forEach(([k, x]) => { list[Number(k)] = x; });
    return list;
  }
  return Object.fromEntries(entries);
};

export function createServer(initial: any) {
  let root: any = clean(initial) ?? {};
  const listeners: Array<{ cb: (v: any) => void; last: string }> = [];
  const read = () => JSON.parse(JSON.stringify(root));
  const fire = () => listeners.forEach(l => {
    const next = JSON.stringify(root);
    if (next !== l.last) { l.last = next; l.cb(read()); }
  });
  const put = (path: string, value: unknown) => {
    const keys = path.split('/');
    const copy = read();
    let node = copy;
    keys.slice(0, -1).forEach(k => { node[k] = node[k] ?? {}; node = node[k]; });
    node[keys[keys.length - 1]] = value;
    root = clean(copy) ?? {};
  };

  // 一台裝置：有自己的 store，看到的是同一個伺服器
  const connect = () => {
    const writes: Array<[string, string, unknown]> = [];
    const received: any[] = [];
    const db: SyncDb = {
      set: (path, value) => { writes.push(['set', path, value]); put(path, value); fire(); },
      update: (path, values) => {
        writes.push(['update', path, values]);
        Object.entries(values).forEach(([k, v]) => put(path ? `${path}/${k}` : k, v));
        fire();
      },
    };
    const store = createSyncStore(db, val => received.push(val));
    listeners.push({ last: JSON.stringify(root), cb: val => store.receive(val) });
    store.load(read());
    return { store, writes, received, view: () => received[received.length - 1] };
  };

  return { connect, read, remote: (path: string, value: unknown) => { put(path, value); fire(); } };
}
