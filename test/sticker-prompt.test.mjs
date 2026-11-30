// 表情系统的**硬约束回归**（001 Task 5.4 / REQ-5 AC4、AC5）。
//
// 这两条是整个表情设计的地基，破了就会悄悄烧钱、或者把 prompt 撑爆：
//
//   AC4  GIVEN 任何轮次 WHEN 统计常驻提示词全文 THEN SHALL NOT 出现表情数据
//   AC5  GIVEN 表情数据 WHEN 出现在 user 消息里 THEN 长度 SHALL ≤ 60 字符
//
// 为什么要专门测：
//   ① 表情库有 218 张（505456846），note 平均 22 字 → 整库约 4800 字 / 约 4000 token。
//      一旦有人图省事把整库塞进 system prompt，**每轮**都烧这么多，而且没人会立刻发现。
//   ② 「常驻提示词」和「快问快答那次独立调用」是**两回事**：
//      快问快答的 system 里带 8 条候选是**故意的**（那是它自己的小调用，280ms 就结束）；
//      而真正聊天那个 turn 的 prompt 里绝不能有表情数据。
//      这个边界很容易被后来的人搞混，所以用测试钉住。
//
// 跑法：node test/sticker-prompt.test.mjs
import assert from 'node:assert';
import { buildQuickSystem } from '../src/quick.js';
import { buildVisibleMessage } from '../src/hidden.js';
import { buildSceneIndex, retrieveScenes } from '../src/sticker-retrieve.js';

let pass = 0;
let fail = 0;
function t(name, fn) {
  try { fn(); console.log(`  ✅ ${name}`); pass++; }
  catch (e) { console.log(`  ❌ ${name}: ${e.message}`); fail++; }
}

/** 造一张假表情 */
const mkRow = (i) => ({
  id: `id-${i}`,
  md5: String(i).padStart(32, '0').toUpperCase(),
  url: `https://p.qpic.cn/a/${i}.png`,
  // 真实库的 note 平均 22 字，这里造得一样长
  note: `场景描述第${i}号：有人说了很离谱的话时发它表示无语和嫌弃`,
  tags: ['麻'],
});

/** 造 N 张假库 */
const mkLib = (n) => Array.from({ length: n }, (_, i) => mkRow(i + 1));

const gro = (msg, fresh) => buildVisibleMessage(msg, fresh, 10);

console.log('=== AC4：常驻提示词里不能有表情数据 ===');

t('**聊天 turn 的可见文本里不含任何 note**', () => {
  const lib = mkLib(200);
  const msg = { scope: 'group', targetId: '1', text: '这也太离谱了', name: '甲', userId: '1' };
  const fresh = [{ name: '甲', text: '这也太离谱了' }];
  const out = gro(msg, fresh);

  // 逐张检查：任何一张的 note 都不能出现在可见文本里
  const leaked = lib.filter((r) => out.includes(r.note.slice(0, 12)));
  assert.deepStrictEqual(leaked.map((r) => r.id), [], '可见文本里混进了表情描述');
  // 也不该出现表情库的特征（md5 / 表情 url）
  assert.ok(!/qpic\.cn/.test(out), '可见文本里出现了表情图片地址');
});

t('可见文本长度与表情库大小无关（这才是「不占常驻」）', () => {
  const msg = { scope: 'group', targetId: '1', text: '在吗', name: '甲', userId: '1' };
  const fresh = [{ name: '甲', text: '在吗' }];
  const small = gro(msg, fresh);
  // 库大小不影响输出 —— 因为 buildVisibleMessage 压根不知道库的存在
  assert.ok(small.length < 200, `可见文本 ${small.length} 字，太长了`);
});

t('**快问快答的 system 只带候选（8 条），不带整库**', () => {
  const lib = mkLib(200);
  const idx = buildSceneIndex(lib);
  const top = retrieveScenes(idx, '这也太离谱了', { topK: 8 });
  const sys = buildQuickSystem([], top.map((x) => ({ note: x.row.note })));

  // ① 只有 8 条
  const numbered = sys.split('\n').filter((l) => /^\d+\. /.test(l.trim()));
  assert.ok(numbered.length <= 8, `带了 ${numbered.length} 条候选，超过 8`);

  // ② 整库 200 条不能进来
  assert.ok(!sys.includes('场景描述第200号'), '整库漏进来了');
  assert.ok(!sys.includes('场景描述第199号'), '整库漏进来了');
});

t('**快问快答 system 总长度有界**（防以后有人加戏）', () => {
  const lib = mkLib(200);
  const idx = buildSceneIndex(lib);
  const top = retrieveScenes(idx, '离谱', { topK: 8 });
  const sys = buildQuickSystem([], top.map((x) => ({ note: x.row.note })));
  // 8 条 × 每条最多 60 字 + 固定说明约 200 字 → 上限给足 1200 字
  assert.ok(sys.length < 1200, `system ${sys.length} 字，超预算`);
});

t('库是 0 张时 buildQuickSystem 退回分类模式（不崩）', () => {
  const sys = buildQuickSystem(['麻', '乐'], []);
  assert.ok(sys.includes('1=麻'));
});

console.log('\n=== AC5：表情数据进 user 消息时 ≤ 60 字符 ===');

t('**每条候选场景被截到 ≤ 60 字**（AC5 的字面要求）', () => {
  const long = [{ note: 'x'.repeat(300) }];
  const sys = buildQuickSystem([], long);
  const line = sys.split('\n').find((l) => l.trim().startsWith('1. '));
  assert.ok(line, '没找到候选行');
  const text = line.trim().replace(/^\d+\.\s*/, '');
  assert.ok(text.length <= 60, `候选描述 ${text.length} 字，超过 60`);
});

t('真实长度（22 字）的 note 不被截断', () => {
  const note = '有人说了很离谱的话时发它表示无语和嫌弃'; // 21 字
  const sys = buildQuickSystem([], [{ note }]);
  assert.ok(sys.includes(note), '正常长度的 note 不该被截');
});

t('**表情库里没有任何东西进 user 消息的可见层**', () => {
  // 可见层只有「昵称: 内容」，不该出现任何表情元数据
  const msg = { scope: 'private', targetId: '1', text: '来发表情', name: '', userId: '1' };
  const out = gro(msg, [{ name: '甲', text: '来发表情' }]);
  assert.strictEqual(out, '来发表情', `私聊可见层应只有原文，实际「${out}」`);
});

console.log('\n=== 组合验证：大库 + 真实检索，全程不泄漏 ===');

t('**200 张库全流程：可见文本干净 + 候选有界**', () => {
  const lib = mkLib(200);
  const idx = buildSceneIndex(lib);
  assert.strictEqual(idx.count, 200);

  const query = '有人吹牛逼吹上天了 笑死';
  const top = retrieveScenes(idx, query, { topK: 8 });
  assert.ok(top.length > 0 && top.length <= 8, `候选 ${top.length} 条`);

  const sys = buildQuickSystem([], top.map((x) => ({ note: x.row.note })));
  // 候选里只能出现 top 里的那些，不能是整库
  const inSys = lib.filter((r) => sys.includes(r.note));
  assert.ok(inSys.length <= 8, `system 里出现了 ${inSys.length} 张表情，超过候选数`);

  // 同时可见层干净
  const out = gro({ scope: 'group', targetId: '1', text: query, name: '甲', userId: '1' }, [{ name: '甲', text: query }]);
  assert.ok(!lib.some((r) => out.includes(r.note)), '可见层泄漏了表情描述');
});

console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
