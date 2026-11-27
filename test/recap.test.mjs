// 012 Phase 1 纯函数层的测试。
//
// 覆盖 requirements.md 里可脱离运行环境的全部验收点：
//   REQ-1 休眠判定（含边界与「没发言但醒着」）
//   REQ-2 历史归一化 + 时间/条数双上限裁剪（保留尾部）
//   REQ-3 无人设提示词 + 输出解析（格式跑偏要判失败）
//   REQ-4 注入文本（含「不要提起背景」那句）
//
// 跑法：node test/recap.test.mjs
import assert from 'node:assert';
import {
  CLAMPS,
  MIN_HISTORY,
  clampInt,
  clampByKey,
  normalizeHistoryItem,
  pickHistory,
  shouldRecap,
  buildRecapSystem,
  buildRecapInput,
  parseRecap,
  formatRecapBlock,
  humanDuration,
} from '../src/recap.js';

let pass = 0;
let fail = 0;
function t(name, fn) {
  try {
    const ret = fn();
    if (ret && typeof ret.then === 'function') throw new Error('本文件用同步 t()');
    console.log(`  ✅ ${name}`); pass++;
  } catch (e) { console.log(`  ❌ ${name}: ${e.message}`); fail++; }
}

const NOW = 1_800_000_000_000;

console.log('=== 夹紧（REQ-2 AC3 / REQ-5 AC5）===');

t('maxCount 100000 → 夹到 200（API 上限也是 200）', () => {
  assert.strictEqual(clampByKey('maxCount', 100000), 200);
});

t('maxCount 3 → 夹到 5', () => {
  assert.strictEqual(clampByKey('maxCount', 3), 5);
});

t('**sleepMinutes 20 → 夹到 30**（主人给的区间下限就是 30）', () => {
  assert.strictEqual(clampByKey('sleepMinutes', 20), 30);
});

t('sleepMinutes 300 → 夹到 240', () => {
  assert.strictEqual(clampByKey('sleepMinutes', 300), 240);
});

t('maxAgeMinutes 5 → 10；9999 → 360', () => {
  assert.strictEqual(clampByKey('maxAgeMinutes', 5), 10);
  assert.strictEqual(clampByKey('maxAgeMinutes', 9999), 360);
});

t('非数字 / null / undefined → 用默认值', () => {
  assert.strictEqual(clampByKey('sleepMinutes', 'abc'), CLAMPS.sleepMinutes.def);
  assert.strictEqual(clampByKey('maxCount', null), CLAMPS.maxCount.def);
  assert.strictEqual(clampByKey('maxTokens', undefined), CLAMPS.maxTokens.def);
});

t('小数被截断（10.9 → 10 → 夹到 30）', () => {
  assert.strictEqual(clampInt(10.9, CLAMPS.sleepMinutes), 30);
});

t('未知 key 抛错（防止手滑写错字段名静默生效）', () => {
  assert.throws(() => clampByKey('nope', 1), /未知的配置项/);
});

console.log('\n=== 历史归一化（REQ-2 AC1）===');

const raw = (over = {}) => ({
  time: 1795652903, // 秒
  user_id: 505456846,
  message: [{ type: 'text', data: { text: '在吗' } }],
  sender: { nickname: 'Veronica', card: '群名片' },
  ...over,
});

t('**time 秒 → 毫秒**', () => {
  const it = normalizeHistoryItem(raw());
  assert.strictEqual(it.time, 1795652903 * 1000);
});

t('**sender.card 优先于 nickname**', () => {
  assert.strictEqual(normalizeHistoryItem(raw()).name, '群名片');
});

t('没有 card 时回落到 nickname', () => {
  const it = normalizeHistoryItem(raw({ sender: { nickname: 'Nick' } }));
  assert.strictEqual(it.name, 'Nick');
});

t('都没有 → 「某人」', () => {
  const it = normalizeHistoryItem(raw({ sender: {} }));
  assert.strictEqual(it.name, '某人');
});

t('图片段记成 [图片]，表情段记成 [表情]', () => {
  const it = normalizeHistoryItem(raw({ message: [{ type: 'image', data: {} }, { type: 'face', data: {} }] }));
  assert.strictEqual(it.text, '[图片][表情]');
});

t('**纯图片也算有内容**（不然群里刷图就没背景了）', () => {
  const it = normalizeHistoryItem(raw({ message: [{ type: 'image', data: {} }] }));
  assert.ok(it);
  assert.strictEqual(it.text, '[图片]');
});

t('**没有可读文本 → null**（纯 at / 纯转发）', () => {
  assert.strictEqual(normalizeHistoryItem(raw({ message: [{ type: 'at', data: { qq: '1' } }] })), null);
  assert.strictEqual(normalizeHistoryItem(raw({ message: [] })), null);
});

t('坏输入不崩', () => {
  for (const bad of [null, undefined, 'x', 42, []]) {
    assert.strictEqual(normalizeHistoryItem(bad), null);
  }
});

t('time 缺失 → 0（保留但不参与时间裁剪）', () => {
  const it = normalizeHistoryItem(raw({ time: undefined }));
  assert.strictEqual(it.time, 0);
});

console.log('\n=== 裁剪（REQ-2 AC2/AC4）===');

const mk = (time, text = 'x') => ({ time, text, name: 'n', userId: '1' });

t('**按时间窗口裁掉过老的**', () => {
  const items = [mk(NOW - 120 * 60000), mk(NOW - 30 * 60000), mk(NOW - 60000)];
  const out = pickHistory(items, { maxAgeMs: 60 * 60000, maxCount: 100, now: NOW });
  assert.deepStrictEqual(out.map((x) => x.time), [NOW - 30 * 60000, NOW - 60000]);
});

t('**按条数保留尾部**（API 返回升序、末条最新）', () => {
  const items = [mk(1), mk(2), mk(3), mk(4), mk(5)];
  const out = pickHistory(items, { maxAgeMs: 0, maxCount: 2, now: NOW });
  assert.deepStrictEqual(out.map((x) => x.time), [4, 5], '要留最新的两条，不是最老的两条');
});

t('**输入乱序也会按时间升序输出**', () => {
  const out = pickHistory([mk(3), mk(1), mk(2)], { maxCount: 10, now: NOW });
  assert.deepStrictEqual(out.map((x) => x.time), [1, 2, 3]);
});

t('两个上限同时生效：先时间后条数', () => {
  const items = [mk(NOW - 999 * 60000), mk(NOW - 5 * 60000), mk(NOW - 1 * 60000)];
  const out = pickHistory(items, { maxAgeMs: 10 * 60000, maxCount: 1, now: NOW });
  assert.strictEqual(out.length, 1);
  assert.strictEqual(out[0].time, NOW - 1 * 60000);
});

t('空文本项被丢掉', () => {
  const out = pickHistory([mk(1, '  '), mk(2, 'ok')], { maxCount: 10, now: NOW });
  assert.strictEqual(out.length, 1);
});

t('time=0（解析失败）不被当成「很久以前」丢掉', () => {
  const out = pickHistory([mk(0, 'a'), mk(NOW, 'b')], { maxAgeMs: 60 * 60000, maxCount: 10, now: NOW });
  assert.strictEqual(out.length, 2);
});

t('maxCount=0 表示不按条数裁', () => {
  assert.strictEqual(pickHistory([mk(1), mk(2)], { maxCount: 0, now: NOW }).length, 2);
});

t('非数组 / null 不崩', () => {
  assert.deepStrictEqual(pickHistory(null, { maxCount: 5, now: NOW }), []);
  assert.deepStrictEqual(pickHistory(undefined, {}), []);
});

t('**裁剪后不足 2 条应当被调用方跳过**（MIN_HISTORY 常量导出）', () => {
  assert.strictEqual(MIN_HISTORY, 2);
  const out = pickHistory([mk(NOW)], { maxCount: 100, now: NOW });
  assert.ok(out.length < MIN_HISTORY);
});

console.log('\n=== 休眠判定（REQ-1）===');

t('42 分钟没活动 + 阈值 30 → 该回顾', () => {
  const r = shouldRecap({ enabled: true, lastActivityAt: NOW - 42 * 60000, now: NOW, sleepMinutes: 30 });
  assert.strictEqual(r.eligible, true);
  assert.strictEqual(r.sleepMs, 42 * 60000);
  assert.ok(r.reason.includes('42 分钟前'));
});

t('**3 分钟没活动 → 不回顾**，reason 带具体值', () => {
  const r = shouldRecap({ enabled: true, lastActivityAt: NOW - 3 * 60000, now: NOW, sleepMinutes: 30 });
  assert.strictEqual(r.eligible, false);
  assert.ok(r.reason.includes('3 分钟前'), r.reason);
  assert.ok(r.reason.includes('30 分钟'), r.reason);
});

t('恰好等于阈值 → 算「睡醒」（>=）', () => {
  const r = shouldRecap({ enabled: true, lastActivityAt: NOW - 30 * 60000, now: NOW, sleepMinutes: 30 });
  assert.strictEqual(r.eligible, true);
});

t('**enabled=false → 一律不回顾**', () => {
  const r = shouldRecap({ enabled: false, lastActivityAt: NOW - 999 * 60000, now: NOW, sleepMinutes: 30 });
  assert.strictEqual(r.eligible, false);
  assert.ok(r.reason.includes('关闭'));
});

t('**lastActivityAt=0（刚启动）→ 视为睡醒**', () => {
  const r = shouldRecap({ enabled: true, lastActivityAt: 0, now: NOW, sleepMinutes: 30 });
  assert.strictEqual(r.eligible, true);
  assert.ok(r.reason.includes('刚启动'));
});

t('阈值被夹紧：传 20 分钟等于 30 分钟', () => {
  const a = shouldRecap({ enabled: true, lastActivityAt: NOW - 25 * 60000, now: NOW, sleepMinutes: 20 });
  assert.strictEqual(a.eligible, false, '25 分钟 < 夹紧后的 30');
});

t('未来时间（时钟回拨）不崩，按不回顾处理', () => {
  const r = shouldRecap({ enabled: true, lastActivityAt: NOW + 60000, now: NOW, sleepMinutes: 30 });
  assert.strictEqual(r.eligible, false);
});

console.log('\n=== 提示词（REQ-3）===');

t('**system 完全无人设**（不含「鱼」「女仆」「你是群成员」这类人设词）', () => {
  const s = buildRecapSystem();
  assert.ok(!/女仆|大肥鱼|人设|你是群成员|QQ 群聊的一员/.test(s), '不该带任何人设');
  assert.ok(s.includes('气氛'), '要说明输出格式');
  assert.ok(s.includes('话题'));
});

t('system 要求不提隐私', () => {
  const s = buildRecapSystem();
  assert.ok(/手机号|隐私|联系方式/.test(s));
});

t('输入拼成「名字: 内容」多行', () => {
  const s = buildRecapInput([
    { name: '甲', text: '在吗' },
    { name: '乙', text: '在' },
  ]);
  assert.strictEqual(s, '甲: 在吗\n乙: 在');
});

t('输入里空文本/空名字不产生空行', () => {
  const s = buildRecapInput([{ name: '甲', text: '  ' }, { name: '', text: 'ok' }]);
  assert.strictEqual(s, '某人: ok');
});

t('输入非数组不崩', () => {
  assert.strictEqual(buildRecapInput(null), '');
});

console.log('\n=== 输出解析（REQ-3 AC3/AC4）===');

t('标准两行 → mood + topics', () => {
  const r = parseRecap('气氛: 大家在互相吐槽加班\n话题: 调休 / 谁请客 / 比赛');
  assert.strictEqual(r.mood, '大家在互相吐槽加班');
  assert.deepStrictEqual(r.topics, ['调休', '谁请客', '比赛']);
});

t('全角冒号也认', () => {
  const r = parseRecap('气氛：轻松\n话题：闲聊');
  assert.strictEqual(r.mood, '轻松');
  assert.deepStrictEqual(r.topics, ['闲聊']);
});

t('**markdown 代码块包裹也能解析**', () => {
  const r = parseRecap('```\n气氛: 热闹\n话题: A\n```');
  assert.strictEqual(r.mood, '热闹');
});

t('顿号/逗号分隔话题', () => {
  assert.deepStrictEqual(parseRecap('气氛: x\n话题: A、B，C').topics, ['A', 'B', 'C']);
});

t('话题超过 3 个只留前 3', () => {
  assert.deepStrictEqual(parseRecap('气氛: x\n话题: A / B / C / D / E').topics, ['A', 'B', 'C']);
});

t('只有气氛没有话题 → topics 为 []', () => {
  const r = parseRecap('气氛: 安静');
  assert.strictEqual(r.mood, '安静');
  assert.deepStrictEqual(r.topics, []);
});

t('**没有气氛行 → null**（宁可跳过也不要半截背景）', () => {
  assert.strictEqual(parseRecap('话题: A / B'), null);
});

t('气氛为空 → null', () => {
  assert.strictEqual(parseRecap('气氛:   \n话题: A'), null);
});

t('空串 / null / 纯噪声 → null', () => {
  assert.strictEqual(parseRecap(''), null);
  assert.strictEqual(parseRecap(null), null);
  assert.strictEqual(parseRecap('我觉得这个群挺好玩的'), null);
});

console.log('\n=== 注入文本（REQ-4）===');

t('标准块包含时长/气氛/话题', () => {
  const s = formatRecapBlock({ mood: '轻松', topics: ['A', 'B'], sleepMs: 42 * 60000 });
  assert.ok(s.includes('你刚睡了 42 分钟'), s);
  assert.ok(s.includes('气氛：轻松'));
  assert.ok(s.includes('话题：A / B'));
});

t('**必须带「不要提起这段背景」**（不加会出 AI 味）', () => {
  const s = formatRecapBlock({ mood: 'x', topics: [] });
  assert.ok(s.includes('不要提起'), s);
});

t('**必须声明「以这段为准」**（injectHiddenContext 是 append-only，背景会累积）', () => {
  // 2026-11-27 真机：同一会话里累积了 9 段背景，模型会同时看到
  // 「你刚睡了 刚刚」和「你刚睡了 1 小时」两份矛盾信息。
  const s = formatRecapBlock({ mood: 'x', topics: ['A'], sleepMs: 3600000 });
  assert.ok(s.includes('以这段为准'), s);
  assert.ok(s.includes('更早的背景已过期'), s);
});
t('没有话题时不出「话题：」空行', () => {
  const s = formatRecapBlock({ mood: 'x', topics: [] });
  assert.ok(!s.includes('话题：'));
});

t('**mood 为空 → 返回空串**（调用方据此跳过注入）', () => {
  assert.strictEqual(formatRecapBlock({}), '');
  assert.strictEqual(formatRecapBlock({ mood: '   ' }), '');
});

t('**sleepMs=Infinity（刚启动）→ 说「你刚回来」，不编时长**', () => {
  // 2026-11-27 真机：进程刚启动时 lastActivityAt=0 → sleepMs=Infinity，
  // 直接拼会打出「睡了 Infinity 分钟」，humanDuration 则算出「NaN 天前」。
  const s = formatRecapBlock({ mood: 'x', topics: [], sleepMs: Infinity });
  assert.ok(s.includes('你刚回来'), s);
  assert.ok(!/Infinity|NaN/.test(s), s);
});

t('sleepMs=0 / 太小 → 也是「你刚回来」（不出现「刚睡了 刚刚」）', () => {
  for (const ms of [0, 5000]) {
    const s = formatRecapBlock({ mood: 'x', topics: [], sleepMs: ms });
    assert.ok(s.includes('你刚回来'), s);
    assert.ok(!s.includes('刚刚'), s);
  }
});
t('时长人话：三档', () => {
  assert.strictEqual(humanDuration(5_000), '刚刚');
  assert.strictEqual(humanDuration(45_000), '45 秒前');
  assert.strictEqual(humanDuration(42 * 60000), '42 分钟前');
  assert.strictEqual(humanDuration(3 * 3600_000), '3 小时前');
});

t('humanDuration 坏输入 → 「刚刚」', () => {
  for (const bad of [null, undefined, -1, NaN, 'x']) {
    assert.strictEqual(humanDuration(bad), '刚刚');
  }
});

console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
