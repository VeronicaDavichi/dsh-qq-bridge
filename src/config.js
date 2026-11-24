// 配置 schema。所有字段都带中文说明 —— 这是 007「从 JSON 到人话」的落点：
// 说明文字会直接渲染进 DSH 设置页，用户不该为了改一个概率去翻文档。
//
// `.extra('volatile', true)` 是 DSH 的「可在设置页热改」标记（不能用 `.volatile()`，
// 那条语法糖只存在于 DSH 自带那份 schemastery）。
import z from '@deepseek-ai/schemastery';

const VOLATILE = { extra: { volatile: true } };

/**
 * 一个要接管的机器人账号。
 *
 * ⚠️ SnowLuma 给 **HTTP 和 WS 各发一个不同的 token**，别填混：
 * - `httpToken` 用于发消息（POST /send_group_msg 等）
 * - `wsToken`   用于收消息（连 :3001 的 WebSocket 握手）
 *
 * 早期版本用 `homeDir` 自动扫描 wsToken，但那非常容易被误解
 * （填错目录 ⇒ 扫不到 ⇒ 握手 1006，且没有明显报错）。改成显式填写。
 */
const Account = z.object({
  qq: z.string()
    .description('要接管的机器人 QQ 号。多个账号就配多条。'),

  nickname: z.string()
    .default('')
    .description('昵称，只用于 Workspace 标题。留空会自动从 SnowLuma 读。'),

  wsUrl: z.string()
    .default('ws://127.0.0.1:3001')
    .description('SnowLuma 的 WebSocket 地址（收消息）。'),

  httpUrl: z.string()
    .default('http://127.0.0.1:3000')
    .description('SnowLuma 的 HTTP 地址（发消息）。'),

  httpToken: z.string()
    .default('')
    .description('【HTTP token】明文写法（不推荐）。留空并改用 httpTokenRef 更安全。'),

  wsToken: z.string()
    .default('')
    .description('【WS token】明文写法（不推荐）。留空并改用 wsTokenRef 更安全。'),

  httpTokenRef: z.string()
    .default('')
    .description('【HTTP token 的变量名】例如 QQ_BRIDGE_HTTP_TOKEN。真值放 DSH 凭证存储或环境变量，配置里不落明文。'),
  wsTokenRef: z.string()
    .default('')
    .description('【WS token 的变量名】例如 QQ_BRIDGE_WS_TOKEN。和 httpTokenRef 不是同一个值。'),

  groups: z.array(z.string())
    .default([])
    .description('这个账号接管哪些群。留空则用下方「运行范围」里的全局群名单。'),

  personPrefix: z.string()
    .default('')
    .description('该账号的人设正文（覆盖全局 llm.personaPrefix）。留空用全局的。'),

  plugins: z.array(z.any())
    .default([])
    .description(
      '该账号的 preset 额外加载的插件行（决定「加载哪些 MCP」）。' +
        '形如 [{ id, name, config }]，name 是插件模块名。留空 = 只有人设。',
    ),
});

/** 唤醒判定：什么时候该让模型说话。 */
const Wake = z.object({
  atMention: z.boolean()
    .default(true)
    .description('被 @ 或引用时唤醒。建议保持开启 —— 这是直接对话。'),

  probability: z.number()
    .min(0).max(1)
    .default(0.01)
    .description('群里没人叫你时，随机接话的概率。0.01 = 1%，嫌吵就调 0。'),

  keywords: z.array(z.string())
    .default([])
    .description('关键词唤醒。留空表示不按关键词触发。'),

  keywordProbability: z.number()
    .min(0).max(1)
    .default(0.02)
    .description('命中关键词后再掷一次骰子的概率。0.02 = 2%。'),

  cooldownMs: z.number()
    .min(0)
    .default(60000)
    .description('两次发言之间的最小间隔（毫秒）。防止连续接话。'),
});

/** 发送行为。 */
const Send = z.object({
  burstMax: z.number()
    .min(1).max(8)
    .default(2)
    .description('一句话最多拆成几条发。1 = 每条都合成一条，不刷屏。'),

  maxSendPerHour: z.number()
    .min(0)
    .default(20)
    .description('每小时最多发多少条。0 表示不限制（不推荐）。'),
});

export const Config = z.object({
  enabled: z.boolean()
    .default(false)
    .description('总开关。关闭后插件不连 SnowLuma、不接管任何消息。')
    .extra('volatile', true),

  accounts: z.array(Account)
    .default([])
    .description('要接管的机器人账号。每个账号一条；不配任何账号 = 插件不工作。')
    .extra('volatile', true),

  wake: Wake.description('唤醒判定：什么时候该说话').extra('volatile', true),

  send: Send.description('发送行为').extra('volatile', true),

  llm: z.object({
    provider: z.string()
      .default('hongwang')
      .description('用哪个 LLM 提供商。留空用 DSH 默认。'),
    model: z.string()
      .default('deepseek-flash')
      .description('用哪个模型。'),
    reasoningEffort: z.string()
      .default('off')
      .description('推理强度。关掉更快，且本插件不需要推理。'),
    agentPreset: z.string()
      .default('')
      .description(
        '指定一个固定的 preset id。留空 = 插件按账号自动注册（推荐，这样每账号能有不同工具集）。',
      ),
    personaPrefix: z.string()
      .default('')
      .description('全局人设正文。账号级 personPrefix 可覆盖它。留空用内置兜底人设。'),
  }).description('模型选择').extra('volatile', true),

  send: z.object({
    burstMax: z.number()
      .min(1).max(8).step(1)
      .default(2)
      .description('一次回复最多拆成几条消息。1 = 永远单条；2 = 像真人补一句。'),
    minGapMs: z.number()
      .min(0).max(5000).step(50)
      .default(300)
      .description('多条之间的间隔（毫秒）。太小会像刷屏，太大显得卡。'),
    maxChars: z.number()
      .min(20).max(2000).step(10)
      .default(300)
      .description('单条上限（字符）。超了会硬切，优先在句号处断。'),
    fallback: z.string()
      .default('嗯')
      .description('模型没说出有效内容时的兜底话术。唤醒即必说，不能装死。'),
    quoteMode: z.union([z.const('mention'), z.const('always'), z.const('never')])
      .default('mention')
      .description(
        '群聊什么时候用引用回复。mention = 只有被 @ / 引用时才引用（默认，插话聊话题不引用）；' +
          'always = 群聊一律引用；never = 从不引用。私聊/复读/表情包永远不引用。',
      ),
  }).description('回复的发送方式（分条 / 间隔 / 引用 / 兜底）').extra('volatile', true),

  /**
   * 快问快答（2026-11-24 新增）。
   *
   * 一次 maxTokens=1 的极短 LLM 调用，决定这一轮走哪条路：
   * 复读 / 表情包 / 正常回。比完整 turn 快一个数量级。
   */
  quick: z.object({
    enabled: z.boolean()
      .default(true)
      .description('是否启用快问快答（1 token 的极短判断）。关掉就每轮都走完整回复。'),
    maxTokens: z.number()
      .min(1).max(16).step(1)
      .default(1)
      .description('快问快答最多出几个 token。默认 1 —— 它只需要吐一个数字。'),
    timeoutMs: z.number()
      .min(200).max(15000).step(100)
      .default(4000)
      .description('快问快答超时（毫秒）。超时就当没判断出来，直接走正常回复，绝不卡住。'),
    window: z.number()
      .min(1).max(20).step(1)
      .default(6)
      .description('快问快答时带最近几条消息。越少越快。'),
  }).description('快问快答（1 token 决定 复读/表情分类/回复）').extra('volatile', true),

  /**
   * 复读（2026-11-24）。
   * 决策分工：代码掷骰子决定「给不给机会」，模型判断「这条是不是真的逆天」。
   * 复读内容只取触发句，不取别人接的话，也不会复读到自己身上。
   */
  repeat: z.object({
    enabled: z.boolean()
      .default(false)
      .description('是否允许复读。开启后，有一定概率把「这条很逆天，可以原样复读」告诉模型，由它自己决定复不复读。'),
    rate: z.number()
      .min(0).max(1).step(0.01)
      .default(0.15)
      .description('复读机会的频率（0~1）。0.15 = 大约每 7 次里给 1 次机会。太高会变成纯复读机。'),
    followEcho: z.boolean()
      .default(true)
      .description(
        '检测到群里已经在复读（最近几条出现两次以上同一句）就立即跟读，' +
          '不调 LLM。这是最真实也最省钱的路径。',
      ),
    echoWindow: z.number()
      .min(2).max(20).step(1)
      .default(6)
      .description('检测「群里在复读」时看最近几条。'),
    echoMinCount: z.number()
      .min(2).max(10).step(1)
      .default(2)
      .description('同一句出现几次算「在复读」。默认 2。'),
  }).description('复读（跟风重复别人那句话）').extra('volatile', true),

  tools: z.object({
    enabled: z.boolean()
      .default(false)
      .description('是否给模型开放工具。默认关闭 = 零工具 = 最快最省。'),
    allow: z.array(z.string())
      .default([])
      .description('开启工具后，允许模型调用哪些（写工具名）。空 = 一个都不给。'),
  }).description('工具可见性（默认零工具）').extra('volatile', true),

  emergency: z.object({
    contactQQ: z.string()
      .default('')
      .description('紧急联络人 QQ 号。出故障时私聊通知这个人；留空则不通知。'),
    cooldownMs: z.number()
      .min(0)
      .default(300000)
      .description('同类故障多久内只通知一次（毫秒）。默认 5 分钟。'),
  }).description('故障通知').extra('volatile', true),

  context: z.object({
    thresholdRatio: z.number()
      .min(0.1).max(0.95)
      .default(0.75)
      .description('上下文用到窗口的这个比例时触发压缩。0.75 = 75%。'),
    targetRatio: z.number()
      .min(0.05).max(0.9)
      .default(0.3)
      .description('压缩后目标比例。0.3 = 30%。压得狠一点可以减少压缩次数（压缩本身要重建缓存，很贵）。'),
    thresholdTokensOverride: z.number()
      .min(0)
      .default(0)
      .description('【测试用】非 0 时用这个绝对 token 数当触发线，忽略百分比。正常使用保持 0。'),
  }).description('上下文压缩').extra('volatile', true),

  runtime: z.object({
    groupAllow: z.array(z.string())
      .default([])
      .description('允许接管的群号。留空表示不接管任何群（安全默认）。'),
    ownerQQ: z.string()
      .default('')
      .description('主人 QQ 号。私聊只认这个号。'),
    dryRun: z.boolean()
      .default(false)
      .description('演练模式：走完整流程但**不真的发消息**，只写日志。用于和旧桥接并存时验证。'),
    sessionPrefix: z.string()
      .default('qqb-')
      .description('DSH 会话 id 前缀。默认 qqb-；隔离测试时改成别的（如 qqtest-），避免和旧桥接共用会话。'),
    workspaceRoot: z.string()
      .default('')
      .description('机器人账号的 Workspace 根目录。留空表示用插件目录下的 workspaces/。每个账号会在其下建一个子目录。'),
  }).description('运行范围').extra('volatile', true),

  /**
   * 固定端口 + token（学 dsh-reverse-proxy-gateway）。
   *
   * 为什么不放 volatile：这两个值决定 server 的监听参数，
   * 改了必须重启进程才能生效，热改没有意义（gateway 也是这么处理的：
   * 它的 RESTART_KEYS = ['port', 'listen']）。
   */
  server: z.object({
    enabled: z.boolean()
      .default(false)
      .description('是否额外开一个独立 HTTP 服务（对外暴露健康状态）。默认关闭——状态已经挂在 DSH 自己的 Web 服务上（/qq-bridge/health），不需要额外端口和 token。只有真要给外部监控单独留入口时才开。'),
    listen: z.string()
      .default('127.0.0.1')
      .description('监听地址。127.0.0.1 只允许本机；0.0.0.0 允许局域网（不推荐，除非你清楚风险）。'),
    port: z.number()
      .min(1024).max(65535).step(1)
      .default(3100)
      .description('固定监听端口。设成固定值后，每次启动地址不变，方便收藏或给别的服务调。'),
    accessToken: z.string()
      .default('')
      .description('固定访问 token：访问 http://<listen>:<port>/?token=该值 免密访问。留空则不启用（只允许本机无 token 访问）。'),
    cookieDays: z.number()
      .min(1).max(3650).step(1)
      .default(30)
      .description('token 换来的 cookie 有效天数。'),
  }).description('固定端口与访问令牌（改了需重启）'),
});

export default Config;
