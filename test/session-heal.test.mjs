// `healEmptySessionDirs` —— 2026-12-08 真坑的回归保护。
//
// ## 坑
//
// `/qq-bridge/session-reset` 删掉了 `session.v4.jsonl.zstd`，但**留下空目录**。
// DSH 的 session-persistence 只看目录存不存在：
//
// - `agents.create()` 认为「会话已存在」→ 走已有会话路径 → **成功**
// - 第一次 turn `claimWrite(id)`：`writers` 里已经有这条 id ⇒ 抛 `SessionAlreadyOwnedError`
//
// 表现得像「群里一片安静、只有一句错误」，而且**重发也不会好**（坏目录一直在）。
//
// ## 这组测试要钉住什么
//
// 1. **空目录**（没有文件）⇒ 删
// 2. **有文件的目录** ⇒ **绝不碰**（宁可报错也不误删历史）
// 3. 别的会话的目录 ⇒ 不碰
// 4. 根目录不存在 / 参数为空 ⇒ 不抛，返回空结果
//
// 跑法：node test/session-heal.test.mjs
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { healEmptySessionDirs } from '../src/session-heal.js';

let pass = 0;
let fail = 0;
function t(name, fn) {
  try { fn(); console.log(`  ✅ ${name}`); pass++; }
  catch (e) { console.log(`  ❌ ${name}: ${e.message}`); fail++; }
}

const SID = 'qqtest-1-g-999';

/** 造一个临时的 sessions 根目录，返回 { root, cleanup } */
function mkRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'heal-'));
  return {
    root,
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

console.log('=== 空目录要删 ===');

t('**空壳目录被删掉**（没有 session 文件）', () => {
  const { root, cleanup } = mkRoot();
  try {
    const ws = path.join(root, '--workspace-a--');
    const sd = path.join(ws, SID);
    fs.mkdirSync(sd, { recursive: true });

    const r = healEmptySessionDirs({ sessionsRoot: root, sessionId: SID });
    assert.strictEqual(r.removed.length, 1, `应该删 1 个，实际 ${r.removed.length}`);
    assert.strictEqual(fs.existsSync(sd), false, '目录还在');
  } finally {
    cleanup();
  }
});

t('目录里只有**子目录**、没有文件 ⇒ 也算空，删', () => {
  const { root, cleanup } = mkRoot();
  try {
    const sd = path.join(root, '--wa--', SID);
    fs.mkdirSync(path.join(sd, 'sub'), { recursive: true });
    const r = healEmptySessionDirs({ sessionsRoot: root, sessionId: SID });
    assert.strictEqual(r.removed.length, 1);
  } finally {
    cleanup();
  }
});

console.log('\n=== 有文件绝不碰（最重要的一条）===');

t('**有 session 文件的目录一个字节都不动**', () => {
  const { root, cleanup } = mkRoot();
  try {
    const sd = path.join(root, '--workspace-b--', SID);
    fs.mkdirSync(sd, { recursive: true });
    const f = path.join(sd, 'session.v4.jsonl.zstd');
    fs.writeFileSync(f, 'DATA', 'utf8');

    const r = healEmptySessionDirs({ sessionsRoot: root, sessionId: SID });
    assert.strictEqual(r.removed.length, 0, '有文件的目录被删了 —— 这是误删历史');
    assert.strictEqual(fs.existsSync(f), true);
    assert.strictEqual(fs.readFileSync(f, 'utf8'), 'DATA');
  } finally {
    cleanup();
  }
});

t('别的会话的空目录不碰（只处理指定 sessionId）', () => {
  const { root, cleanup } = mkRoot();
  try {
    const other = path.join(root, '--workspace-c--', 'someone-else');
    fs.mkdirSync(other, { recursive: true });

    const r = healEmptySessionDirs({ sessionsRoot: root, sessionId: SID });
    assert.strictEqual(r.removed.length, 0);
    assert.strictEqual(fs.existsSync(other), true, '别人的会话目录被删了');
  } finally {
    cleanup();
  }
});

t('多个工作区里都有这个空目录 ⇒ 全删', () => {
  const { root, cleanup } = mkRoot();
  try {
    const a = path.join(root, '--w1--', SID);
    const b = path.join(root, '--w2--', SID);
    fs.mkdirSync(a, { recursive: true });
    fs.mkdirSync(b, { recursive: true });

    const r = healEmptySessionDirs({ sessionsRoot: root, sessionId: SID });
    assert.strictEqual(r.removed.length, 2);
    assert.strictEqual(fs.existsSync(a), false);
    assert.strictEqual(fs.existsSync(b), false);
  } finally {
    cleanup();
  }
});

t('一个空、一个有文件 ⇒ 只删空的那个', () => {
  const { root, cleanup } = mkRoot();
  try {
    const empty = path.join(root, '--w1--', SID);
    const hasFile = path.join(root, '--w2--', SID);
    fs.mkdirSync(empty, { recursive: true });
    fs.mkdirSync(hasFile, { recursive: true });
    fs.writeFileSync(path.join(hasFile, 'session.v4.jsonl.zstd'), 'X');

    const r = healEmptySessionDirs({ sessionsRoot: root, sessionId: SID });
    assert.strictEqual(r.removed.length, 1);
    assert.strictEqual(fs.existsSync(empty), false);
    assert.strictEqual(fs.existsSync(hasFile), true);
  } finally {
    cleanup();
  }
});

console.log('\n=== 坏输入不崩 ===');

t('根目录不存在 ⇒ 空结果，不抛', () => {
  const r = healEmptySessionDirs({
    sessionsRoot: path.join(os.tmpdir(), 'definitely-not-here-' + Date.now()),
    sessionId: SID,
  });
  assert.deepStrictEqual(r.removed, []);
  assert.deepStrictEqual(r.errors, []);
});

t('参数为空 ⇒ 返回 errors，不抛', () => {
  assert.doesNotThrow(() => healEmptySessionDirs({}));
  assert.doesNotThrow(() => healEmptySessionDirs());
  const r = healEmptySessionDirs({ sessionsRoot: '', sessionId: '' });
  assert.ok(Array.isArray(r.errors));
});

t('log 回调被调用（排查时能看到删了什么）', () => {
  const { root, cleanup } = mkRoot();
  try {
    const sd = path.join(root, '--w--', SID);
    fs.mkdirSync(sd, { recursive: true });
    const msgs = [];
    healEmptySessionDirs({ sessionsRoot: root, sessionId: SID, log: (m) => msgs.push(m) });
    assert.ok(msgs.some((m) => m.includes('[heal]')), `没打日志：${JSON.stringify(msgs)}`);
  } finally {
    cleanup();
  }
});

console.log('\n=== 反假绿 ===');

t('确实创建并删除过目录（否则上面全是空过）', () => {
  const { root, cleanup } = mkRoot();
  try {
    const sd = path.join(root, '--w--', SID);
    fs.mkdirSync(sd, { recursive: true });
    assert.strictEqual(fs.existsSync(sd), true);
    const r = healEmptySessionDirs({ sessionsRoot: root, sessionId: SID });
    assert.strictEqual(r.removed.length, 1);
    assert.ok(r.checked >= 1, 'checked 应该数到至少一个工作区目录');
  } finally {
    cleanup();
  }
});

console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
