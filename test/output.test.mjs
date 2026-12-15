// 输出包装（分条 / 清洗 / 兜底）的单测。Task 2.5，验收见 REQ-1。
// 跑法：node test/output.test.mjs
import assert from 'node:assert';
import { splitReply, cleanReply, pickFallback, buildOutgoing, isBlankReply } from '../src/output.js';

let pass = 0;
let fail = 0;
function t(name, fn) {
  try { fn(); console.log(`  ✅ ${name}`); pass++; }
  catch (e) { console.log(`  ❌ ${name}: ${e.message}`); fail++; }
}

/** splitReply 的 opts 形状（注意：不是 config 形状） */
const o = (over = {}) => ({ burstMax: 2, maxChars: 300, ...over });

/** buildOutgoing / pickFallback 的 config 形状 */
const cfg = (over = {}) => ({ send: { burstMax: 2, maxChars: 300, fallback: '嗯', ...over } });

console.log('=== cleanReply：去 markdown ===');

t('粗体标记去掉，内容保留', () => assert.strictEqual(cleanReply('**加粗**文字'), '加粗文字'));
t('行内代码去掉反引号', () => assert.strictEqual(cleanReply('用 `npm test` 跑'), '用 npm test 跑'));
t('删除线去掉', () => assert.strictEqual(cleanReply('~~删掉~~'), '删掉'));
t('行首列表标记去掉', () => assert.strictEqual(cleanReply('- 第一项'), '第一项'));
t('行首标题标记去掉', () => assert.strictEqual(cleanReply('## 小标题'), '小标题'));
t('行首引用标记去掉', () => assert.strictEqual(cleanReply('> 引用的话'), '引用的话'));

console.log('\n=== cleanReply：去元描述 ===');

t('「我回复：」前缀去掉', () => assert.strictEqual(cleanReply('我回复：好啊'), '好啊'));
t('「回复：」前缀去掉', () => assert.strictEqual(cleanReply('回复：好啊'), '好啊'));
t('「AI:」前缀去掉', () => assert.strictEqual(cleanReply('AI: 好啊'), '好啊'));
t('正文里的「回复」不当前缀删（只在开头）', () => {
  assert.strictEqual(cleanReply('这条消息我回复过了'), '这条消息我回复过了');
});

console.log('\n=== cleanReply：去外层引号 ===');

t('英文双引号整段包裹 → 去掉', () => assert.strictEqual(cleanReply('"去吃饭吧"'), '去吃饭吧'));
t('中文引号整段包裹 → 去掉', () => assert.strictEqual(cleanReply('“去吃饭吧”'), '去吃饭吧'));
t('直角引号整段包裹 → 去掉', () => assert.strictEqual(cleanReply('「去吃饭吧」'), '去吃饭吧'));
t('引号只包一部分 → 保留', () => {
  assert.strictEqual(cleanReply('他说「走」'), '他说「走」');
});

console.log('\n=== splitReply：分条 ===');

t('一句 → 1 条', () => {
  assert.deepStrictEqual(splitReply('今天好热。', o()), ['今天好热。']);
});

t('两句 → 2 条', () => {
  assert.deepStrictEqual(splitReply('今天好热。空调坏了吧？', o()), ['今天好热。', '空调坏了吧？']);
});

t('三句且 burstMax=2 → 不逐句均分（1 句 + 2 句），不丢内容、不加省略号', () => {
  const r = splitReply('甲。乙。丙。', o());
  assert.strictEqual(r.length, 2, `实际 ${r.length} 条`);
  // 2026-12-15 最终语义：只有回车太多（非空行数 > burstMax）才按行均分；
  // 普通多句话不逐句均分——前 burstMax-1 条照常，剩余句子并入最后一条，不丢后文。
  assert.deepStrictEqual(r, ['甲。', '乙。丙。']);
  assert.ok(!r[1].endsWith('…'), '不该再追加截断省略号');
});

t('burstMax=1 → 强制单条，但内容合并完整', () => {
  const r = splitReply('甲。乙。丙。', o({ burstMax: 1 }));
  assert.deepStrictEqual(r, ['甲。乙。丙。']);
});

t('按行切出来的短句合并时用换行隔开（不粘成一个词）', () => {
  const r = splitReply('第一行\n第二行\n第三行', o({ burstMax: 2 }));
  assert.deepStrictEqual(r, ['第一行', '第二行\n第三行']);
});

t('burstMax=3 → 三条', () => {
  assert.strictEqual(splitReply('甲。乙。丙。', o({ burstMax: 3 })).length, 3);
});

t('换行分段会切成多条', () => {
  assert.deepStrictEqual(splitReply('第一行\n第二行', o()), ['第一行', '第二行']);
});

t('感叹号连用算一个句末', () => {
  assert.deepStrictEqual(splitReply('真的吗！！！太好了！！！', o()), ['真的吗！！！', '太好了！！！']);
});

console.log('\n=== splitReply：不该被切的情形 ===');

t('逗号不切（否则一句话被切碎）', () => {
  assert.strictEqual(splitReply('今天天气不错，我们出去走走吧。', o({ burstMax: 5 })).length, 1);
});

t('单个英文句号不切（避免切断 IP / 版本号）', () => {
  assert.deepStrictEqual(splitReply('192.168.0.1 不通', o()), ['192.168.0.1 不通']);
  assert.deepStrictEqual(splitReply('升到 v1.5.0 了', o()), ['升到 v1.5.0 了']);
});

t('过短片段并到前一条', () => {
  const r = splitReply('好长的一段话在这里。嗯', o());
  assert.strictEqual(r.length, 1);
  assert.ok(r[0].endsWith('嗯'));
});

console.log('\n=== splitReply：空输出与兜底 ===');

t('空串 → []', () => assert.deepStrictEqual(splitReply('', o()), []));
t('只有空白 → []', () => assert.deepStrictEqual(splitReply('   \n  ', o()), []));
t('只有标点 → 原样发（标点也是情绪）', () => assert.deepStrictEqual(splitReply('。。。', o()), ['。。。']));
t('[SILENT] → []', () => assert.deepStrictEqual(splitReply('[SILENT]', o()), []));
t('（不回复） → []', () => assert.deepStrictEqual(splitReply('（不回复）', o()), []));

t('pickFallback 用配置值', () => assert.strictEqual(pickFallback(cfg({ fallback: '诶' })), '诶'));
t('pickFallback 留空 → 默认「嗯」', () => assert.strictEqual(pickFallback(cfg({ fallback: '  ' })), '嗯'));
t('pickFallback 没配 → 默认「嗯」', () => assert.strictEqual(pickFallback({}), '嗯'));

console.log('\n=== 会话级覆盖（002 Task 4.1 / 4.3）===');

t('**会话级 fallbackReplies 优先于全局 send.fallback**', () => {
  const eff = { fallbackReplies: ['在', '咋了'] };
  const got = pickFallback(cfg({ fallback: '全局兜底' }), eff);
  assert.ok(['在', '咋了'].includes(got), '应该从会话级数组里挑，实际：' + got);
});

t('会话级数组为空时退回全局', () => {
  assert.strictEqual(pickFallback(cfg({ fallback: '全局兜底' }), { fallbackReplies: [] }), '全局兜底');
});

t('会话级数组全是空白时也退回全局', () => {
  assert.strictEqual(pickFallback(cfg({ fallback: '全局兜底' }), { fallbackReplies: ['  ', ''] }), '全局兜底');
});

t('不传 eff 时行为不变（向后兼容）', () => {
  assert.strictEqual(pickFallback(cfg({ fallback: '诶' })), '诶');
});

t('**会话级 burstMax 优先于全局**', () => {
  const raw = '一。二。三。四。五。';
  const globalCfg = cfg({ burstMax: 5, maxChars: 500 });
  const withGlobal = buildOutgoing(raw, globalCfg);
  const withSession = buildOutgoing(raw, globalCfg, { burstMax: 1 });
  assert.ok(withSession.parts.length <= 1, '会话级 burstMax=1 应该只发 1 条，实际 ' + withSession.parts.length);
  assert.ok(withGlobal.parts.length >= withSession.parts.length, '全局没被压到 1 条');
});

t('会话级不给 burstMax 时用全局', () => {
  const raw = '一。二。';
  const a = buildOutgoing(raw, cfg({ burstMax: 2 }), {});
  const b = buildOutgoing(raw, cfg({ burstMax: 2 }));
  assert.strictEqual(a.parts.length, b.parts.length);
});

t('空输出时兜底也用会话级话术', () => {
  const r = buildOutgoing('', cfg({ fallback: '全局' }), { fallbackReplies: ['会话级'] });
  assert.strictEqual(r.usedFallback, true);
  assert.strictEqual(r.parts[0], '会话级');
});

console.log('\n=== splitReply：超长硬切 ===');

t('超长会被切成多条，且不超过 burstMax', () => {
  const r = splitReply('啊'.repeat(700), o({ burstMax: 2, maxChars: 300 }));
  assert.ok(r.length <= 2, `实际 ${r.length} 条，不该超过 burstMax`);
  assert.ok(r.every((x) => typeof x === 'string' && x.length > 0));
});

t('硬切优先在句末标点处断', () => {
  const long = '这是一句话。'.repeat(60); // 360 字
  const r = splitReply(long, o({ burstMax: 5, maxChars: 100 }));
  assert.ok(r.length >= 2);
  for (const p of r.slice(0, -1)) {
    assert.ok(p.endsWith('。'), `片段应以句号断：${p.slice(-10)}`);
  }
});

console.log('\n=== cleanReply：去 markdown 表格 / 分隔线 / 有序列表 ===');

t('表格行整行删掉', () => {
  const md = '| 场景 | 推荐写法 |\n| --- | --- |\n| 步骤 | 有序列表 |\n正文';
  assert.strictEqual(cleanReply(md), '正文');
});

t('分隔线整行删掉', () => {
  assert.strictEqual(cleanReply('上面\n---\n下面'), '上面\n下面');
  assert.strictEqual(cleanReply('上面\n***\n下面'), '上面\n下面');
  assert.strictEqual(cleanReply('上面\n___\n下面'), '上面\n下面');
});

t('有序列表标记去掉', () => {
  assert.strictEqual(cleanReply('1. 第一步'), '第一步');
  assert.strictEqual(cleanReply('2) 第二步'), '第二步');
  assert.strictEqual(cleanReply('10. 第十步'), '第十步');
});

t('嵌套列表标记去掉', () => {
  assert.strictEqual(cleanReply('  - 子项'), '子项');
});

t('连续空行压成一个', () => {
  assert.strictEqual(cleanReply('甲\n\n\n\n乙'), '甲\n\n乙');
});

t('真实案例：480 字 markdown 小作文被清洗（2026-11-24 实测）', () => {
  const real = [
    '收到，我多说两句：',
    '',
    '**一、关于"分条"**',
    '1. 有序列表：适合步骤。',
    '2. 无序列表：适合并列要点。',
    '',
    '| 场景 | 推荐写法 |',
    '| --- | --- |',
    '| 步骤教学 | 有序列表 |',
    '',
    '> 这是引用块。',
    '---',
    '**最后补一条**：走纯净内容。',
  ].join('\n');
  const out = cleanReply(real);
  assert.ok(!out.includes('**'), '不该剩粗体标记');
  assert.ok(!out.includes('|'), '不该剩表格');
  assert.ok(!out.includes('---'), '不该剩分隔线');
  assert.ok(!/^\d+\./m.test(out), '不该剩有序列表标记');
  assert.ok(!/^>/m.test(out), '不该剩引用标记');
  assert.ok(out.includes('走纯净内容'), '正文要保留');
});

console.log('\n=== isBlankReply：只有空/纯空白才算空 ===');

t('空串 / 纯空白 → 没内容', () => {
  assert.strictEqual(isBlankReply(''), true);
  assert.strictEqual(isBlankReply('   \n '), true);
});

t('任何标点都是有效回复（2026-11-24 姐姐定的：句号也是情绪）', () => {
  assert.strictEqual(isBlankReply('？'), false);
  assert.strictEqual(isBlankReply('？？？'), false);
  assert.strictEqual(isBlankReply('。'), false);
  assert.strictEqual(isBlankReply('。。。'), false);
  assert.strictEqual(isBlankReply('……'), false);
  assert.strictEqual(isBlankReply('！'), false);
  assert.strictEqual(isBlankReply('、,;'), false);
});

t('有文字/数字 → 一定有内容', () => {
  assert.strictEqual(isBlankReply('嗯'), false);
  assert.strictEqual(isBlankReply('？嗯'), false);
  assert.strictEqual(isBlankReply('123'), false);
});

t('「？」不被兜底替换（人设里明确允许回「？」）', () => {
  const r = buildOutgoing('？', cfg());
  assert.deepStrictEqual(r.parts, ['？']);
  assert.strictEqual(r.usedFallback, false);
});

t('「？？？」也不被兜底', () => {
  const r = buildOutgoing('？？？', cfg());
  assert.strictEqual(r.usedFallback, false);
});

t('单个句号原样发出去，不换成兜底', () => {
  const r = buildOutgoing('。', cfg({ fallback: '诶' }));
  assert.deepStrictEqual(r.parts, ['。']);
  assert.strictEqual(r.usedFallback, false);
});

console.log('\n=== buildOutgoing：最终产物 ===');

t('正常文本 → 原样分条，不用兜底', () => {
  const r = buildOutgoing('甲。乙。丙。', cfg());
  assert.strictEqual(r.usedFallback, false);
  assert.strictEqual(r.parts.length, 2);
});

t('空输出 → 兜底话术，标记 usedFallback', () => {
  const r = buildOutgoing('', cfg({ fallback: '诶嘿' }));
  assert.strictEqual(r.usedFallback, true);
  assert.deepStrictEqual(r.parts, ['诶嘿']);
});

t('只有标点 → 原样发（标点也是情绪），不用兜底', () => {
  const r = buildOutgoing('。。。', cfg());
  assert.strictEqual(r.usedFallback, false);
  assert.deepStrictEqual(r.parts, ['。。。']);
});

t('模型说 [SILENT] → 仍要发兜底（唤醒即必说，不能装死）', () => {
  const r = buildOutgoing('[SILENT]', cfg({ fallback: '诶' }));
  assert.strictEqual(r.usedFallback, true);
  assert.deepStrictEqual(r.parts, ['诶']);
});

t('配置缺失也能工作（全用默认）', () => {
  const r = buildOutgoing('你好。', {});
  assert.deepStrictEqual(r.parts, ['你好。']);
});

console.log('\n=== 契约：条数永远 <= burstMax ===');

t('各种输入 × burstMax 1..4 都不超限', () => {
  const inputs = [
    '甲。乙。丙。丁。戊。',
    '第一行\n第二行\n第三行\n第四行\n第五行',
    '啊'.repeat(700),
    '长句。'.repeat(100),
  ];
  for (const burstMax of [1, 2, 3, 4]) {
    for (const input of inputs) {
      const r = splitReply(input, o({ burstMax, maxChars: 100 }));
      assert.ok(
        r.length <= burstMax,
        `burstMax=${burstMax} 输入长度=${input.length} 实际=${r.length}`,
      );
      assert.ok(r.length >= 1, '有内容就不该返回空');
    }
  }
});

console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
