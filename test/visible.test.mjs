// 可见层内容格式的测试（2026-11-24 定稿版）。
// 跑法：node test/visible.test.mjs
import assert from 'node:assert';
import { buildVisibleMessage } from '../src/hidden.js';

let pass = 0;
let fail = 0;
function t(name, fn) {
  try { fn(); console.log(`  ✅ ${name}`); pass++; }
  catch (e) { console.log(`  ❌ ${name}: ${e.message}`); fail++; }
}

console.log('=== 私聊：只显示原文 ===');

t('无前缀、无昵称、无 QQ 号', () => {
  const m = { scope: 'private', senderId: '505456846', text: '啊啊啊啊啊' };
  assert.strictEqual(buildVisibleMessage(m, [], 10), '啊啊啊啊啊');
});

t('即使有增量历史，私聊也只显示原文', () => {
  const m = { scope: 'private', senderId: '505456846', text: '当前这句' };
  const inc = [{ name: '主人', id: '505456846', text: '上一句' }];
  assert.strictEqual(buildVisibleMessage(m, inc, 10), '当前这句');
});

console.log('\n=== 群聊：增量 + 空行分隔 ===');

t('格式：历史行 + 空行 + 当前行（无加粗）', () => {
  const m = { scope: 'group', senderName: 'Veronica Davichi', senderId: '505456846', text: '啊啊啊啊' };
  const inc = [
    { name: 'EDF', id: '453', text: 'blabla' },
    { name: 'ABC', id: '123', text: 'blabla' },
    { name: 'Veronica Davichi', id: '505456846', text: '啊啊啊啊' },
  ];
  assert.strictEqual(
    buildVisibleMessage(m, inc, 10),
    'EDF(453): blabla\nABC(123): blabla\n\nVeronica Davichi(505456846)：啊啊啊啊',
  );
});

t('不能出现 Markdown 加粗（DSH 不渲染，会显示字面星号）', () => {
  const m = { scope: 'group', senderName: '张三', senderId: '111', text: '你好' };
  const inc = [{ name: '张三', id: '111', text: '你好' }];
  const out = buildVisibleMessage(m, inc, 10);
  assert.ok(!out.includes('**'), '不该有 ** 星号: ' + out);
});

t('只有当前一条时（首次触发）没有空行', () => {
  const m = { scope: 'group', senderName: '张三', senderId: '111', text: '你好' };
  assert.strictEqual(buildVisibleMessage(m, [{ name: '张三', id: '111', text: '你好' }], 10), '张三(111)：你好');
});

t('没有昵称时历史行用 QQ 号补齐', () => {
  const m = { scope: 'group', senderId: '999', text: 'x' };
  const inc = [{ id: '888', text: 'y' }, { id: '999', text: 'x' }];
  const out = buildVisibleMessage(m, inc, 10);
  assert.ok(out.includes('888(888): y'), '实际: ' + out);
});

t('超限只留最新 9 条历史（+ 空行 + 当前 = 11 行）', () => {
  const many = Array.from({ length: 15 }, (_, i) => ({ name: 'U' + i, id: String(i), text: 'm' + i }));
  const m = { scope: 'group', senderName: 'U14', senderId: '14', text: 'm14' };
  const out = buildVisibleMessage(m, many, 10);
  const lines = out.split('\n');
  assert.strictEqual(lines.length, 11, `实际 ${lines.length} 行（9 历史 + 1 空行 + 1 当前）`);
  assert.ok(lines[0].startsWith('U5('), '应该从 U5 开始，实际: ' + lines[0]);
  assert.strictEqual(lines[9], '', '第 10 行应该是空行');
  assert.ok(lines[10].includes('U14'), '最后一行应该是当前句');
});

console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
