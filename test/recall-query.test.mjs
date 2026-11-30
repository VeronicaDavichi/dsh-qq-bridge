// 004 Phase 1 —— recall 纯函数层的测试。
//
// 这层是整个 memory recall 的地基，防的回归：
//   ① 分词与 amarantine 不同规则 → BM25 对不上，查「延期」永远 0 命中
//   ② 错误被当成记忆注入（`isError` 不检查 / 非 JSON 不检查）
//   ③ 注入没截断 → 实测返回 4.5~24KB，一次能把 prompt 撑爆
//   ④ 输出不稳定 → 每轮破坏 prompt 前缀缓存
//   ⑤ 跨库重复条目各占一份额度 → 浪费本来就不多的 400 字符
//   ⑥ 纯语气（哈哈哈哈）被当成实体 → 每句大笑都白查一次记忆
//
// 跑法：node test/recall-query.test.mjs
import assert from 'node:assert';
import {
  isCjk,
  bigramTokens,
  STOPWORDS,
  hasEntity,
  buildRecallQuery,
  parseRecallPayload,
  isNearDuplicate,
  mergeRecallResults,
  formatRecallBlock,
  stripPlaceholders,
  RECALL_HEAD,
  RECALL_TAIL,
} from '../src/recall-query.js';

let pass = 0;
let fail = 0;
function t(name, fn) {
  try { fn(); console.log(`  ✅ ${name}`); pass++; }
  catch (e) { console.log(`  ❌ ${name}: ${e.message}`); fail++; }
}

console.log('=== 分词：必须与 amarantine tokenize.py 同规则 ===');

t('CJK 判定覆盖扩展 A / 基本区 / 假名 / 谚文', () => {
  assert.strictEqual(isCjk('兄'), true);       // 基本区
  assert.strictEqual(isCjk('㐀'), true);       // 扩展 A
  assert.strictEqual(isCjk('あ'), true);       // 平假名
  assert.strictEqual(isCjk('한'), true);       // 谚文
  assert.strictEqual(isCjk('a'), false);
  assert.strictEqual(isCjk('1'), false);
});

t('**文档里的例子必须对上**（含「延期」）', () => {
  const tk = bigramTokens('张三决定项目A延期到六月');
  assert.deepStrictEqual(tk.slice(0, 4), ['张三', '三决', '决定', '定项']);
  assert.ok(tk.includes('延期'), '查「延期」必须命中 —— 这正是 bigram 存在的理由');
});

t('2 字查询切出它自己（unigram 会切碎，trigram 切不出）', () => {
  assert.deepStrictEqual(bigramTokens('延期'), ['延期']);
});

t('单字 CJK 原样保留', () => {
  assert.deepStrictEqual(bigramTokens('草'), ['草']);
});

t('英文按非字母数字切开并转小写', () => {
  assert.deepStrictEqual(bigramTokens('Hello, World!'), ['hello', 'world']);
});

t('英文数字混排：CJK 段与非 CJK 段分开切', () => {
  assert.deepStrictEqual(bigramTokens('项目A 2026'), ['项目', 'a', '2026']);
});

t('空 / null / 纯标点 → 空数组', () => {
  assert.deepStrictEqual(bigramTokens(''), []);
  assert.deepStrictEqual(bigramTokens(null), []);
  assert.deepStrictEqual(bigramTokens('，。！'), []);
});

console.log('\n=== 实体判定 ===');

t('有实义 → true', () => {
  assert.strictEqual(hasEntity('这个报告什么时候交'), true);
  assert.strictEqual(hasEntity('延期了'), true);
  assert.strictEqual(hasEntity('主人讨厌柿子'), true);
});

t('**纯语气不算实体**（否则每句大笑都白查一次）', () => {
  for (const s of ['哈哈哈哈', '啊啊啊啊', '666666', '草', '嗯嗯', '哦哦哦']) {
    assert.strictEqual(hasEntity(s), false, `「${s}」被误判成有实体`);
  }
});

t('**「妈妈」是真词，不能被语气规则误杀**', () => {
  // 同一字重复 ≠ 语气词。这条防的是「一刀切按重复字符过滤」的写法。
  assert.strictEqual(hasEntity('妈妈说什么'), true);
});

t('空 → false', () => {
  assert.strictEqual(hasEntity(''), false);
  assert.strictEqual(hasEntity(null), false);
});

t('已知实体集优先：命中算 true', () => {
  const known = new Set(['延期', '柿子']);
  assert.strictEqual(hasEntity('延期', known), true);
});

t('停用词表不是空的，也不是无限大', () => {
  assert.ok(STOPWORDS.size >= 40 && STOPWORDS.size <= 200, `实际 ${STOPWORDS.size} 个`);
  assert.ok(STOPWORDS.has('的'));
});

console.log('\n=== 构造查询词：分层扩充 1 → 4 → 8 → 放弃 ===');

t('触发句本身有实体 → 只用那一句', () => {
  const r = buildRecallQuery([
    { text: '今天天气不错' },
    { text: '那个报告交了吗' },
  ]);
  assert.strictEqual(r.usedMessages, 1);
  assert.ok(r.query.includes('报告'));
});

t('触发句无实体 → 补上文', () => {
  const r = buildRecallQuery([
    { text: '张三那个项目延期了' },
    { text: '嗯嗯' },
    { text: '哈哈哈' },
  ]);
  assert.ok(r, '应该靠上文补出来');
  assert.ok(r.usedMessages > 1, `实际用了 ${r.usedMessages} 句`);
  assert.ok(r.query.includes('延期'));
});

t('**全都无实体 → null**（调用方据此不查）', () => {
  assert.strictEqual(buildRecallQuery([{ text: '啊' }, { text: '嗯' }, { text: '哈哈哈' }]), null);
});

t('空列表 → null', () => {
  assert.strictEqual(buildRecallQuery([]), null);
  assert.strictEqual(buildRecallQuery(null), null);
});

t('最多不超过 maxSentences 句', () => {
  const msgs = Array.from({ length: 20 }, (_, i) => ({ text: `第${i}句内容` }));
  const r = buildRecallQuery(msgs, { maxSentences: 8 });
  assert.ok(r.usedMessages <= 8, `用了 ${r.usedMessages} 句`);
});

console.log('\n=== 解析返回：三种失败必须都认出来 ===');

t('**isError → 不当记忆**（超时也是这个形态，不抛异常）', () => {
  const r = parseRecallPayload({ isError: true, content: [{ text: 'timed out' }] });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.reason, 'isError');
  assert.deepStrictEqual(r.materials, []);
});

t('**非 JSON → 不当记忆**（否则错误文本被注入）', () => {
  const r = parseRecallPayload({ content: [{ text: 'boom: something failed' }] });
  assert.strictEqual(r.ok, false);
});

t('**没有 materials 数组 → 不当记忆**', () => {
  const r = parseRecallPayload({ content: [{ text: '{"a":1}' }] });
  assert.strictEqual(r.ok, false);
});

t('正常返回 → ok + materials', () => {
  const payload = { materials: [{ event_id: 'e1', summary: 'x' }], degraded: false };
  const r = parseRecallPayload({ content: [{ text: JSON.stringify(payload) }] });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.materials.length, 1);
  assert.strictEqual(r.degraded, false);
});

t('degraded / partial 如实透出', () => {
  const payload = { materials: [], degraded: true, partial: true };
  const r = parseRecallPayload({ content: [{ text: JSON.stringify(payload) }] });
  assert.strictEqual(r.degraded, true);
  assert.strictEqual(r.partial, true);
});

t('null / 空 content 不崩', () => {
  assert.strictEqual(parseRecallPayload(null).ok, false);
  assert.strictEqual(parseRecallPayload({ content: [] }).ok, false);
});

console.log('\n=== 去重 ===');

t('完全相同 → 近似重复', () => {
  assert.strictEqual(isNearDuplicate('主人周五要交 Q4 报告', '主人周五要交 Q4 报告'), true);
});

t('只差空白/标点 → 近似重复', () => {
  assert.strictEqual(isNearDuplicate('主人周五要交Q4报告', '主人周五要交 Q4 报告。'), true);
});

t('不同的事 → 不重复', () => {
  assert.strictEqual(isNearDuplicate('主人讨厌柿子', '主人养了一条蓝色大肥鱼'), false);
});

t('长度差太大 → 不重复（省一次集合运算）', () => {
  assert.strictEqual(isNearDuplicate('短', '这是一段很长很长完全不同的内容'), false);
});

console.log('\n=== 合并多库结果 ===');

const S1 = { server: 'amarantine', materials: [
  { event_id: 'e1', summary: '主人周五要交 Q4 报告' },
  { event_id: 'e2', summary: '主人讨厌柿子' },
] };
const S2 = { server: 'memory', materials: [
  { event_id: 'e1', summary: '主人周五要交 Q4 报告' },        // 同 id
  { event_id: 'e9', summary: '主人周五要交Q4报告' },          // 近似重复（不同 id）
  { event_id: 'e3', summary: '主人养了一条蓝色大肥鱼' },
] };

t('**同 event_id 只留一条**', () => {
  const out = mergeRecallResults([S1, S2]);
  assert.strictEqual(out.filter((x) => x.eventId === 'e1').length, 1);
});

t('**跨库近似重复也只留一条**（先出现的赢）', () => {
  const out = mergeRecallResults([S1, S2]);
  const hits = out.filter((x) => x.summary.includes('Q4'));
  assert.strictEqual(hits.length, 1, `实际 ${hits.length} 条：${hits.map((x) => x.server)}`);
  assert.strictEqual(hits[0].server, 'amarantine', '应该是先调用的那个库赢');
});

t('**来源标注必须保留**（多库时要能分清谁说的）', () => {
  const out = mergeRecallResults([S1, S2]);
  assert.ok(out.every((x) => x.server), '每条都要有 server');
  assert.ok(new Set(out.map((x) => x.server)).size >= 2, '应该有两个库');
});

t('maxItems 生效', () => {
  // ⚠️ 每条必须**真的不同** —— 第一版用「第N条完全不同的记忆内容」，
  // 只差一个数字，被 isNearDuplicate 判成近似重复合并掉了，测试假红。
  const words = ['报告', '柿子', '大肥鱼', '咖啡', '出差', '体检', '房租', '年会', '机票', '面试'];
  const many = { server: 's', materials: Array.from({ length: 30 }, (_, i) => ({
    event_id: `e${i}`,
    summary: `关于${words[i % words.length]}的第${i}件完全不同的事情记录内容`,
  })) };
  assert.strictEqual(mergeRecallResults([many], { maxItems: 4 }).length, 4);
});

t('空 summary 被跳过；空输入不崩', () => {
  assert.deepStrictEqual(mergeRecallResults([{ server: 's', materials: [{ event_id: 'e', summary: '  ' }] }]), []);
  assert.deepStrictEqual(mergeRecallResults([]), []);
  assert.deepStrictEqual(mergeRecallResults(null), []);
});

console.log('\n=== 渲染注入块 ===');

const ITEMS = [
  { server: 'amarantine', summary: '主人周五要交 Q4 报告' },
  { server: 'amarantine', summary: '主人讨厌柿子' },
  { server: 'memory', summary: '主人养了一条蓝色大肥鱼' },
];

t('有头有尾有来源', () => {
  const out = formatRecallBlock(ITEMS);
  assert.ok(out.startsWith(RECALL_HEAD));
  assert.ok(out.endsWith(RECALL_TAIL));
  assert.ok(out.includes('[amarantine]'));
  assert.ok(out.includes('[memory]'));
});

t('**空 → null**（不是空标题，调用方据此完全不注入）', () => {
  assert.strictEqual(formatRecallBlock([]), null);
  assert.strictEqual(formatRecallBlock(null), null);
  assert.strictEqual(formatRecallBlock([{ summary: '  ' }]), null);
});

t('**总长 ≤ maxChars**（实测材料 4.5~24KB，不截会撑爆 prompt）', () => {
  const many = Array.from({ length: 40 }, (_, i) => ({ server: 's', summary: `第${i}条记忆：这是一段比较长的摘要内容用来测试截断逻辑` }));
  const out = formatRecallBlock(many, { maxChars: 400 });
  assert.ok(out, '应该还有内容');
  assert.ok([...out].length <= 400, `实际 ${[...out].length} 字，超过 400`);
});

t('超长时出现「已省略」提示', () => {
  const many = Array.from({ length: 40 }, (_, i) => ({ server: 's', summary: `第${i}条记忆：这是一段比较长的摘要内容用来测试截断逻辑` }));
  const out = formatRecallBlock(many, { maxChars: 200 });
  assert.ok(out.includes('已省略'), out.slice(0, 120));
});

t('单条超长被截断并加省略号', () => {
  const out = formatRecallBlock([{ server: 's', summary: '很'.repeat(300) }], { maxChars: 400 });
  assert.ok(out.includes('…'), '长条目应该有省略号');
});

t('**输出逐字节稳定**（否则每轮破坏 prompt 前缀缓存）', () => {
  const a = formatRecallBlock(ITEMS);
  const b = formatRecallBlock(ITEMS);
  assert.strictEqual(a, b);
});

t('withServer=false 时不带 [来源]', () => {
  const out = formatRecallBlock(ITEMS, { withServer: false });
  assert.ok(!out.includes('[amarantine]'));
  assert.ok(out.includes('· '));
});

t('**绝不出现 raw_quotes / trace 这类元数据**（体积来源）', () => {
  // 即使误传了带这些字段的对象，渲染也只能用 summary
  const dirty = [{
    server: 's',
    summary: '正常摘要',
    raw_quotes: ['不该出现的一句话'],
    trace: { empty_reason: 'no_candidate' },
  }];
  const out = formatRecallBlock(dirty);
  assert.ok(!out.includes('不该出现的一句话'), 'raw_quotes 泄漏了');
  assert.ok(!out.includes('no_candidate'), 'trace 泄漏了');
});

console.log('\n=== QQ 占位符不算内容（真机踩过）===');

await t('**纯占位符不是实体**（一张图不该触发一次记忆查询）', () => {
  // 2026-11-30 真机：`hasEntity("[图片]")` 返回 true，查询词就是字面的「[图片]」，
  // 必然召回到一堆不相关的东西，白花一次 MCP 调用。
  for (const s of ['[图片]', '[表情]', '[动画表情]', '[视频]', '[语音]', '[文件]']) {
    assert.strictEqual(hasEntity(s), false, `「${s}」被误判成有实体`);
  }
});

await t('纯 @QQ号 不是实体', () => {
  assert.strictEqual(hasEntity('@2647970675'), false);
  assert.strictEqual(hasEntity('@2647970675 @123456'), false);
});

await t('占位符后面有真内容 → 仍是实体', () => {
  assert.strictEqual(hasEntity('[图片] 这是截图里的报错'), true);
  assert.strictEqual(hasEntity('@2647970675 那个报告交了吗'), true);
});

await t('stripPlaceholders 只剥占位符，不伤正文', () => {
  assert.strictEqual(stripPlaceholders('@123 [图片] 报错了 [表情]'), '报错了');
  assert.strictEqual(stripPlaceholders('正常一句话'), '正常一句话');
  assert.strictEqual(stripPlaceholders('[图片]'), '');
  assert.strictEqual(stripPlaceholders(null), '');
});

await t('**构造查询时占位符不会变成查询词**', () => {
  const r = buildRecallQuery([{ text: '[图片]' }, { text: '那个报告交了吗' }]);
  assert.ok(!r.query.includes('[图片]'), `查询词里还有占位符：${r.query}`);
  assert.ok(r.query.includes('报告'));
});

await t('全是占位符 → null（不查）', () => {
  assert.strictEqual(buildRecallQuery([{ text: '[图片]' }, { text: '[表情]' }]), null);
});

console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
