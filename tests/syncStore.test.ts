import assert from 'node:assert/strict';
import test, { mock } from 'node:test';
import { createServer } from './fakeDb.ts';

const seed = () => ({
  state: { checkedItems: { a: true }, handoverItems: [{ id: 'h1', label: '交接甲', statusId: 's' }] },
  trash: [{ id: 'x', label: '舊', statusId: 's', trashedAt: 1 }],
  workRecords: [{ id: 'r1', title: '紀錄', content: '內容' }],
  workRecordsInitialized: true,
});

const TRASH = seed().trash;

const withClock = (fn: () => void) => () => {
  mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000_000 });
  try { fn(); } finally { mock.timers.reset(); }
};

test('剛寫入的 2 秒內別台改了資料，2 秒後看得到', withClock(() => {
  const server = createServer(seed());
  const device = server.connect();
  device.store.saveBoard({ a: true, b: true }, seed().state.handoverItems, TRASH);
  mock.timers.tick(500);
  server.remote('workRecords', [{ id: 'r2', title: '別台新增', content: '內容' }]);
  mock.timers.tick(2000);
  assert.equal(device.view().workRecords[0].id, 'r2');
}));

test('只有自己寫入時，不會把畫面資料重套一次（不閃動、游標不跳）', withClock(() => {
  const server = createServer(seed());
  const device = server.connect();
  // 連續打字
  for (const label of ['交', '交接', '交接事']) {
    device.store.saveBoard({ a: true }, [{ id: 'h1', label, statusId: 's' }], TRASH);
    mock.timers.tick(300);
  }
  mock.timers.tick(10_000);
  assert.equal(device.received.length, 1);
}));

test('2 秒內收到別台資料後自己又打字，等停手才套用，且含自己最後打的字', withClock(() => {
  const server = createServer(seed());
  const device = server.connect();
  device.store.saveBoard({ a: true }, [{ id: 'h1', label: '甲', statusId: 's' }], TRASH);
  server.remote('trash', []);
  mock.timers.tick(1500);
  device.store.saveBoard({ a: true }, [{ id: 'h1', label: '甲乙', statusId: 's' }], TRASH);
  mock.timers.tick(1500);
  assert.equal(device.received.length, 1, '最後一次寫入不到 2 秒，不套用');
  mock.timers.tick(600);
  assert.equal(device.view().state.handoverItems[0].label, '甲乙');
  assert.equal(device.view().trash, undefined);
}));

test('收到別台更新後，把同樣內容交回來存，不寫入資料庫', withClock(() => {
  const server = createServer(seed());
  const device = server.connect();
  server.remote('state/checkedItems/c', true);
  const data = device.view();
  device.store.saveBoard(data.state.checkedItems, data.state.handoverItems, data.trash);
  device.store.saveWorkRecords(data.workRecords);
  device.store.saveWorkRecordGroups([]);
  assert.deepEqual(device.writes, []);
}));

test('內容真的不同（例如清掉過期垃圾）仍會寫入', withClock(() => {
  const server = createServer(seed());
  const device = server.connect();
  device.store.saveBoard(seed().state.checkedItems, seed().state.handoverItems, []);
  assert.equal(server.read().trash, undefined);
}));

test('空資料庫也會送出首次讀取結果', withClock(() => {
  const device = createServer(null).connect();
  assert.equal(device.received.length, 1);
}));

test('切換帳號或離開後，不再套用排隊中的資料', withClock(() => {
  const server = createServer(seed());
  const device = server.connect();
  device.store.saveBoard({ a: true, b: true }, [], TRASH);
  server.remote('trash', []);
  device.store.dispose();
  mock.timers.tick(5000);
  assert.equal(device.received.length, 1);
}));

// 兩台裝置各改不同的東西，後寫的那台還沒套用前一台的改動
const stale = (initial: any, act: (a: any, b: any, server: ReturnType<typeof createServer>) => void) => withClock(() => {
  const server = createServer(initial);
  const a = server.connect();
  const b = server.connect();
  // b 剛寫過東西，2 秒內不會套用 a 的改動
  b.store.saveWorkRecordGroups([{ id: 'g', title: '群組' }]);
  act(a, b, server);
});
const items = () => seed().state.handoverItems;

test('兩台勾不同項目，兩個都留著', stale(seed(), (a, b, server) => {
  a.store.saveBoard({ a: true, b: true }, items(), TRASH);
  b.store.saveBoard({ a: true, c: true }, items(), TRASH);
  assert.deepEqual(server.read().state.checkedItems, { a: true, b: true, c: true });
}));

test('一台改交接、另一台勾選，互不蓋掉', stale(seed(), (a, b, server) => {
  a.store.saveBoard({ a: true }, [{ id: 'h1', label: '改過', statusId: 's' }], TRASH);
  b.store.saveBoard({ a: true, c: true }, items(), TRASH);
  assert.equal(server.read().state.handoverItems[0].label, '改過');
  mock.timers.tick(3000);
  assert.equal(b.view().state.handoverItems[0].label, '改過');
  assert.equal(b.view().state.checkedItems.c, true);
}));

// 別台把「乙」從基本事項搬到時段，這台還沒看到就改了其中一邊
const config = { basic: [{ id: '甲' }, { id: '乙' }], shifts: [{ id: 's', tasks: [{ id: '丙' }] }], statuses: [{ id: 'p' }] };
for (const [side, basic, shifts] of [
  ['基本事項', [{ id: '甲', label: '改名' }, { id: '乙' }], config.shifts],
  ['時段項目', config.basic, [{ id: 's', tasks: [{ id: '丙', label: '改名' }] }]],
] as const) {
  test(`別台搬動項目時這台改${side}：項目不會不見，也不會變兩份`, stale({ config }, (a, b, server) => {
    a.store.saveConfig([{ id: '甲' }], [{ id: 's', tasks: [{ id: '丙' }, { id: '乙' }] }], config.statuses);
    b.store.saveConfig(basic, shifts, config.statuses);
    const saved = server.read().config;
    const ids = [...saved.basic, ...saved.shifts[0].tasks].map((t: any) => t.id).sort();
    assert.deepEqual(ids, ['丙', '乙', '甲']);
  }));
}

test('項目設定沒有變就不寫，舊資料留在設定裡的其他欄位也不會被刪', () => {
  const server = createServer({ config: { ...config, dutyLog: { title: '舊' } } });
  const device = server.connect();
  device.store.saveConfig(config.basic, config.shifts, config.statuses);
  assert.deepEqual(device.writes, []);
});

test('清空勾選會刪掉鍵，結果和整包寫回相同', () => {
  const server = createServer(seed());
  const a = server.connect();
  a.store.saveBoard({ b: false }, [], TRASH);
  assert.deepEqual(server.read().state, { checkedItems: { b: false } });
  a.store.saveBoard({}, [], TRASH);
  assert.equal(server.read().state, undefined);
});

test('全部清空時，別台剛勾、這台還沒收到的也一起清掉', stale(seed(), (a, b, server) => {
  a.store.saveBoard({ a: true, late: true }, items(), TRASH);
  b.store.clearChecks();
  b.store.saveBoard({}, items(), TRASH);
  assert.equal(server.read().state.checkedItems, undefined);
  mock.timers.tick(3000);
  assert.equal(b.received.length, 1, '之後不會又冒出別台那個勾');
  assert.equal(a.view().state.checkedItems, undefined);
}));

test('只清這個時段時，別台剛勾的其他項目還在', stale(seed(), (a, b, server) => {
  a.store.saveBoard({ a: true, late: true }, items(), TRASH);
  b.store.saveBoard({ kept: true }, items(), TRASH);
  assert.deepEqual(server.read().state.checkedItems, { late: true, kept: true });
}));

// 一台完成交接（移到垃圾桶）、另一台同時從垃圾桶還原：不管誰先寫到，兩筆都還在其中一邊
const both = { state: { handoverItems: [{ id: 'h1' }] }, trash: [{ id: 'x' }] };
const finish = (d: any) => d.store.saveBoard({}, [], [{ id: 'h1' }, { id: 'x' }]);
const restore = (d: any) => d.store.saveBoard({}, [{ id: 'x' }, { id: 'h1' }], []);

for (const [label, first, second] of [['先完成後還原', finish, restore], ['先還原後完成', restore, finish]] as const) {
  test(`${label}：交接不會兩邊都不見`, stale(both, (a, b, server) => {
    first(a);
    second(b);
    const { state, trash } = server.read();
    const ids = [...(state?.handoverItems ?? []), ...(trash ?? [])].map((i: any) => i.id).sort();
    assert.deepEqual(ids, ['h1', 'x']);
  }));
}

test('完成交接只送出一次寫入，不會停在只寫了一半', withClock(() => {
  const device = createServer(both).connect();
  finish(device);
  assert.deepEqual(device.writes.map(([kind, path, values]) => [kind, path, Object.keys(values as object).sort()]),
    [['update', '', ['state/handoverItems', 'trash']]]);
}));

test('全部清空時，這台一個勾都還沒看到，別台剛勾的也要清掉', stale({ state: { handoverItems: [{ id: 'h1' }] } }, (a, b, server) => {
  a.store.saveBoard({ late: true }, [{ id: 'h1' }], undefined);
  b.store.clearChecks();
  b.store.saveBoard({}, [{ id: 'h1' }], undefined);
  assert.deepEqual(server.read().state, { handoverItems: [{ id: 'h1' }] });
  mock.timers.tick(3000);
  assert.equal(a.view().state.checkedItems, undefined);
}));

test('清空一個時段時，別台剛勾的同時段項目也清掉，其他時段留著', stale(seed(), (a, b, server) => {
  a.store.saveBoard({ a: true, late: true, other: true }, items(), TRASH);
  b.store.clearChecks(['a', 'late']);
  b.store.saveBoard({}, items(), TRASH);
  assert.deepEqual(server.read().state.checkedItems, { other: true });
}));
