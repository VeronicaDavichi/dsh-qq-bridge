// 配置 schema。所有字段都带「人话四件套」—— 这是 007「从 JSON 到人话」的落点：
// 说明文字会直接渲染进配置页面，用户不该为了改一个概率去翻文档。
//
// 四件套格式（统一，便于审视与测试）：
//   <一句话：这个字段干什么>
//   推荐：<推荐值 + 一句为什么>
//   影响：<调大/调小/填错的后果 + 边界>
//
// `.extra('volatile', true)` 是 DSH 的「可在设置页热改」标记（不能用 `.volatile()`，
// 那条语法糖只存在于 DSH 自带那份 schemastery）。
import z from '@deepseek-ai/schemastery';

/**
 * 拼一个符合「人话四件套」的说明。
 *
 * @param {string} what  这个字段干什么
 * @param {string} recommend  推荐值 + 一句为什么
 * @param {string} impact  影响 / 边界 / 填错的后果
 * @returns {string}
 */
function say(what, recommend, impact) {
  return `${what}\n推荐：${recommend}\n影响：${impact}`;
}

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
    .description(
      say(
        '要接管的机器人 QQ 号（不是你的号）。多个账号就配多条。',
        '填 SnowLuma 里登录的那个机器人号。',
        '填错 = 收不到任何消息，而且日志里看不出原因。',
      ),
    ),

  nickname: z.string()
    .default('')
    .description(
      say(
        '昵称，只用于工作区标题显示。',
        '留空 —— 会自动从 SnowLuma 读，省得手抄错。',
        '纯粹影响观感，填错不影响收发。',
      ),
    ),

  wsUrl: z.string()
    .default('ws://127.0.0.1:3001')
    .description(
      say(
        'SnowLuma 的 WebSocket 地址（用来收消息）。',
        '保持默认 ws://127.0.0.1:3001。',
        '端口对不上就连不上，现象是日志刷「WS 断开（code=1006）」并且收不到任何消息。',
      ),
    ),

  httpUrl: z.string()
    .default('http://127.0.0.1:3000')
    .description(
      say(
        'SnowLuma 的 HTTP 地址（用来发消息）。',
        '保持默认 http://127.0.0.1:3000。',
        '填错 = 能收到消息但一条都发不出去。',
      ),
    ),

  httpToken: z.string()
    .default('')
    .description(
      say(
        '【HTTP token 明文】直接写 token 值，不推荐。',
        '留空，改用下面的 httpTokenRef。',
        '明文会留在配置文件里，截图/备份时容易泄露。',
      ),
    ),

  wsToken: z.string()
    .default('')
    .description(
      say(
        '【WS token 明文】直接写 token 值，不推荐。',
        '留空，改用下面的 wsTokenRef。',
        '同上；另外它和 HTTP token **不是同一个值**，填混会握手失败。',
      ),
    ),

  httpTokenRef: z.string()
    .default('')
    .description(
      say(
        '【HTTP token 的变量名】真值放 DSH 凭证或环境变量，配置里只写名字。',
        '填 QQ_BRIDGE_HTTP_TOKEN。',
        '名字写错或环境变量没配 = 发不出消息（收消息不受影响），日志报「httpToken 取不到」。',
      ),
    ),

  wsTokenRef: z.string()
    .default('')
    .description(
      say(
        '【WS token 的变量名】和 httpTokenRef 是两个不同的值。',
        '填 QQ_BRIDGE_WS_TOKEN。',
        '写错 = 收不到消息（发消息不受影响）。⚠️ 最容易犯的错就是把这两个填成同一个。',
      ),
    ),

  groups: z.array(z.string())
    .default([])
    .description(
      say(
        '这个账号接管哪些群（群号，一个一条）。',
        '填这个号要接的群。',
        '⚠️ 留空 = 这个账号一个群都不接管。配完 token 发现机器人不理人，先查这里。',
      ),
    ),

  privateAllow: z.array(z.string())
    .default([])
    .description(
      say(
        '这个账号的私聊允许范围：只有这些 QQ 号私聊它才会回。',
        '填你自己的 QQ 号。可以填多个（给自己和小号都开）。',
        '⚠️ 留空 = 所有私聊全部拒绝（不是「谁都回」）。群聊不受这里影响。',
      ),
    ),

  dryRun: z.boolean()
    .default(false)
    .description(
      say(
        '这个账号的演练模式：走完整流程但**不真的发消息**，只写日志。',
        '关闭。',
        '开启后这个账号的群看不到任何回复（日志里能看到本该发什么），用于和旧桥接并存时验证。',
      ),
    ),

  sessionPrefix: z.string()
    .default('')
    .description(
      say(
        '这个账号的 DSH 会话 id 前缀。',
        '留空 —— 用默认的 qqb-。隔离测试时可改成 qqtest-。',
        '改了就看不到原来的会话历史（等于新开一批）；不同账号用不同前缀可以避免串会话。',
      ),
    ),

  workspaceRoot: z.string()
    .default('')
    .description(
      say(
        '这个账号的工作区根目录。',
        '留空 —— 用插件目录下的 workspaces/，每个账号在其下建一个子目录。',
        '改了历史会话会挂到别的工作区去，界面上像「记录丢了」。',
      ),
    ),

  /**
   * 这个账号单独用哪张人设卡（010 REQ-5 第①层）。
   *
   * 与 `personaCards`（多张拼接）的区别：
   *   - `personaCard`  **单值**，是「优先级最高的一层」，用于「一个账号一张脸」
   *   - `personaCards` 多值，按顺序拼接（语气 + 禁忌 各一张那种用法）
   *
   * 两者都填时 `personaCard` 赢（详见 src/persona-pick.js 的 pickPersonaName）。
   */
  personaCard: z.string()
    .default('')
    .description(
      say(
        '这个账号单独用哪张人设卡（单张）。',
        '留空 —— 用全局默认（persona.defaultName）；全局也没设就按「只有一张就自动用」的规则。',
        '挂多个账号时用这个：账号 A 演毒舌鱼，账号 B 演正经助手，各用各的脸。',
      ),
    ),

  personaCards: z.array(z.string())
    .default([])
    .description(
      say(
        '这个账号用哪几张人设卡（多张按顺序拼接）。',
        '留空 —— 用全局默认卡片；全局也没有就用内置兜底人设。',
        '每张卡是一个 markdown 文件，点上面的「添加」新建。' +
          '多张卡的正文会用 --- 分隔拼起来，比如「语气」+「禁忌」各一张。',
      ),
    ),

  /**
   * 长期记忆工具（2026-12-15）：账号级、只能配 0 或 1 个。
   *
   * 两个字段成对使用：类型（mcp / skill）+ 名字。旧 tools.enabled / tools.allow
   * 保留作扩展；session 级 mcpAllow / mcpDeny 也只作用在旧扩展集合上。
   */
  memoryToolKind: z.string()
    .default('')
    .description(
      say(
        '长期记忆工具类型（mcp 或 skill，只能配一个；和下面的名字成对填写）',
        '留空 —— 保持零工具；要配就填一个 MCP 或 DSH skill（还没加载也可以先配着）。',
        'mcp = 放行该 MCP 的全部工具；skill = 放行 skill 工具（已有会话的 preset 已固定，可能需要重置/新建会话）。未加载的名字会先记日志、加载后生效；旧的 tools.* 字段仍作为扩展叠加。',
      ),
    ),

  memoryToolName: z.string()
    .default('')
    .description(
      say(
        '长期记忆工具名字（只填一个：MCP server 名或 DSH skill 名）',
        '和上面的类型成对填写；mcp 如 amarantine，skill 如某个 DSH skill 名。',
        '留空或只填一半 = 不生效；填多个（逗号/空格分隔）会被忽略；不会自动加载，但未加载也可以先配着。',
      ),
    ),

  plugins: z.array(z.any())
    .default([])
    .description(
      say(
        '该账号的 preset 额外加载的插件行（决定「加载哪些 MCP」）。',
        '留空。',
        '留空 = 只有人设、零工具、最快最省；填了形如 [{ id, name, config }]。',
      ),
    ),
});

/** 唤醒判定：什么时候该让模型说话。 */
const Wake = z.object({
  atMention: z.boolean()
    .default(true)
    .description(
      say(
        '被 @ 或被引用时唤醒。',
        '保持开启 —— 这是最明确的「有人在跟你说话」。',
        '关掉 = 有人点名也不理，几乎肯定不是你想要的。',
      ),
    ),

  probability: z.number()
    .min(0).max(1).step(0.01)
    .default(0.01)
    .description(
      say(
        '群里没人叫你时，随机接话的概率（0~1）。',
        '0.01（即 1%）—— 够偶尔冒个泡，又不吵。',
        '调高更热闹但显得话多；调 0 = 只在被 @ 或命中关键词时说话。',
      ),
    ),

  keywords: z.array(z.string())
    .default([])
    .description(
      say(
        '关键词唤醒：出现这些词就可能接话。',
        '留空 —— 先跑一段时间再按需加。',
        '填了会额外触发（还要过 keywordProbability 那一次骰子），太多词等于变相调高概率。',
      ),
    ),

  keywordProbability: z.number()
    .min(0).max(1).step(0.01)
    .default(0.02)
    .description(
      say(
        '命中关键词后，再掷一次骰子决定要不要真的接话（0~1）。',
        '0.02（即 2%）—— 听到关键词也不该次次都插话。',
        '调高 = 听到关键词就更容易搭腔；填 1 = 只要出现关键词就一定醒。',
      ),
    ),

  cooldownMs: z.number()
    .min(0).step(1000)
    .default(60000)
    .description(
      say(
        '两次发言之间的最小间隔（毫秒）。',
        '60000（1 分钟）。',
        '调小容易连续接话显得吵；调大可能错过话题高潮。',
      ),
    ),
});

/** 发送行为：分条 / 间隔 / 引用 / 兜底。 */
const Send = z.object({
  burstMax: z.number()
    .min(1).max(8).step(1)
    .default(2)
    .description(
      say(
        '一次回复最多拆成几条消息。',
        '2 —— 像真人补一句，又不至于刷屏。',
        '1 = 永远单条；调大会把长回复拆成好几条连发。',
      ),
    ),

  minGapMs: z.number()
    .min(0).max(5000).step(50)
    .default(300)
    .description(
      say(
        '多条之间的发送间隔（毫秒）。',
        '300。',
        '太小几秒内连发像刷屏；太大显得卡顿、像网络延迟。',
      ),
    ),

  maxChars: z.number()
    .min(20).max(2000).step(10)
    .default(300)
    .description(
      say(
        '单条消息的字数上限。',
        '300 —— 群里没人看你发长文。',
        '超了会优先在句号处硬切，不丢后文。只有回车太多（非空行数 > burstMax）时才按行均分到各条；普通多句话不逐句均分，前几条照常、剩余句子并入最后一条（单条可能超过这个上限）。',
      ),
    ),

  fallback: z.string()
    .default('嗯')
    .description(
      say(
        '模型没说出有效内容时的兜底话术。',
        '「嗯」—— 短、不突兀、也不会被当成有意义的表态。',
        '唤醒即必说，不能装死；填太长或太正式会显假。',
      ),
    ),

  quoteMode: z.union([z.const('mention'), z.const('always'), z.const('never')])
    .default('mention')
    .description(
      say(
        '群聊什么时候用「引用回复」。私聊 / 复读 / 表情包永远不引用。',
        'mention —— 只有被 @ 或被引用时才引用，主动插话不引用。',
        'always = 群聊一律引用（插话时像在打断别人）；never = 从不引用（分不清在回谁）。',
      ),
    ),
});

/**
 * 快问快答（2026-11-24 新增）。
 *
 * 一次 maxTokens=1 的极短 LLM 调用，决定这一轮走哪条路：
 * 复读 / 表情分类 / 正常回。比完整 turn 快一个数量级。
 */
/**
 * SnowLuma 启动器（2026-12-10）。
 *
 * 为什么路径要用户自己填：SnowLuma 装哪儿是**环境事实**，代码猜不到。
 * 硬编码某个盘符在别人机器上必然错，用户换版本目录也会错。
 *
 * 为什么默认不自动启动：启动 SnowLuma 会拉起 QQ 客户端 hook，
 * 那是重操作。默认让人手动点，知道自己在做什么。
 */
const SnowLuma = z.object({
  path: z
    .string()
    .default('')
    .description(
      say(
        'SnowLuma 的安装目录（里面有 index.mjs 那个文件夹）。',
        '留空 —— 那就不能从插件里启动，得自己开终端跑。',
        '填了之后配置页上会出现「启动 / 停止」按钮。例如 D:\\Programs\\SnowLuma-2.4.2',
      ),
    ),

  autoStart: z
    .boolean()
    .default(false)
    .description(
      say(
        '插件启动时顺便把 SnowLuma 也拉起来。',
        '关闭 —— 想自己控制什么时候连 QQ。',
        '开启 = 开机跟着 DSH 一起起；但如果 SnowLuma 本来就在跑，会跳过（不重复启动）。',
      ),
    ),

  nodeBin: z
    .string()
    .default('')
    .description(
      say(
        '用哪个 node 启动（可执行文件路径）。',
        '留空 —— 用 PATH 里的 `node`。',
        '装了好几个 Node 版本、或者 PATH 里没有 node 时才需要填。',
      ),
    ),
}).description('SnowLuma（QQ 连接层）的启动配置').extra('volatile', true);

const Quick = z.object({
  enabled: z.boolean()
    .default(true)
    .description(
      say(
        '快问快答：每轮先花 1 个 token 判断「复读 / 发表情 / 正常回」。',
        '开启 —— 省下的是一次完整 turn 的钱。',
        '关掉 = 每轮都走完整回复，更慢更贵，但判断更自由。',
      ),
    ),

  maxTokens: z.number()
    .min(1).max(16).step(1)
    .default(4)
    .description(
      say(
        '快问快答最多输出几个 token（这是**输出**上限，不是请求携带的 token 数）。',
        '4 —— 它只需要吐一个字符，但留点余量防止被截断。',
        '调到 1 在部分分词器下可能只拿到半截字符（比如想吐 "1." 只收到 "1"）；调太大多花几分钱但判定不会更准。',
      ),
    ),

  timeoutMs: z.number()
    .min(200).max(15000).step(100)
    .default(4000)
    .description(
      say(
        '快问快答的超时时间（毫秒）。',
        '4000。',
        '超时就当没判断出来、直接走正常回复（绝不卡住）；调太小会经常来不及判断。',
      ),
    ),

  window: z.number()
    .min(1).max(20).step(1)
    .default(6)
    .description(
      say(
        '快问快答时带最近几条消息做依据。',
        '6。',
        '越少越快；太少会看不出「群里是不是已经在复读」。',
      ),
    ),
});

/**
 * 复读（2026-11-24）。
 * 决策分工：代码掷骰子决定「给不给机会」，模型判断「这条是不是真的逆天」。
 * 复读内容只取触发句，不取别人接的话，也不会复读到自己身上。
 */
const Repeat = z.object({
  enabled: z.boolean()
    .default(false)
    .description(
      say(
        '是否允许复读（跟风重复别人那句话）。',
        '关闭 —— 想要节目效果再打开。',
        '开启后有一定概率把「这条很逆天，可以原样复读」告诉模型，由它自己决定复不复读。',
      ),
    ),

  rate: z.number()
    .min(0).max(1).step(0.01)
    .default(0.15)
    .description(
      say(
        '复读机会的频率（0~1）。',
        '0.15，即 15%（大约每 7 次给 1 次机会）。',
        '⚠️ 填 1.0 = 100% = 每次都交给模型判断，很容易变成纯复读机。',
      ),
    ),

  followEcho: z.boolean()
    .default(true)
    .description(
      say(
        '检测到群里已经在复读（最近几条出现两次以上同一句）就立即跟读。',
        '开启 —— 最真实也最省钱，完全不调 LLM。',
        '关掉就只能靠模型判断，会迟钝很多。',
      ),
    ),

  echoWindow: z.number()
    .min(2).max(20).step(1)
    .default(6)
    .description(
      say(
        '检测「群里在复读」时看最近几条。',
        '6。',
        '太小抓不到跟读，太大会把前面的老梗也算进当前这波。',
      ),
    ),

  echoMinCount: z.number()
    .min(2).max(10).step(1)
    .default(2)
    .description(
      say(
        '同一句出现几次算「在复读」。',
        '2 —— 两个人刷同一句就已经很显眼了。',
        '调到 3 以上更难触发，跟风会明显迟钝。',
      ),
    ),
});

/** 工具可见性。 */
const Tools = z.object({
  enabled: z.boolean()
    .default(false)
    .description(
      say(
        '是否给模型开放工具。',
        '关闭 —— 零工具最快最省（每轮少传 200+ 个工具定义）。',
        '开启后模型能调工具，但每轮输入会明显变大，费用和延迟都上升。',
      ),
    ),

  allow: z.array(z.string())
    .default([])
    .description(
      say(
        '开放工具时，允许调用哪些（写工具名）。',
        '留空 —— 即使 enabled 开着也不给任何工具。',
        '要真的给工具，必须在这里逐条列出；空数组 = 一个都不给。',
      ),
    ),
});

/** 故障通知。 */
const Emergency = z.object({
  contactQQ: z.string()
    .default('')
    .description(
      say(
        '紧急联络人 QQ 号：出非连接类故障时私聊通知这个人。',
        '填你自己的号。',
        '留空 = 出故障只写日志，没人会知道。（连接类故障不通知，因为它会自己重连。）',
      ),
    ),

  notify: z.array(z.union([z.const('llm'), z.const('db'), z.const('preset')]))
    .default(['llm', 'db', 'preset'])
    .description(
      say(
        '哪几类故障值得私聊打扰你。',
        '三类都要（llm / db / preset）—— 这三个都会让功能明显变差。',
        '从里面去掉某个 = 那类只写日志、不通知。' +
          '连接类（snowluma）不在这里：通道本身断了就发不出去，放了也没用。' +
          '记忆/向量类也没有：当前没有这两个服务（见 008 requirements.md 的 REQ-3）。',
      ),
    ),

  cooldownMs: z.number()
    .min(0).step(1000)
    .default(300000)
    .description(
      say(
        '同类故障多久内只通知一次（毫秒）。',
        '300000（5 分钟）。',
        '调小会被故障刷屏；调大会漏掉持续存在的故障。',
      ),
    ),
});

/** 上下文压缩。 */
const Context = z.object({
  thresholdRatio: z.number()
    .min(0.1).max(0.95).step(0.05)
    .default(0.75)
    .description(
      say(
        '上下文用到窗口的这个比例时触发压缩（0.1~0.95）。',
        '0.75（即 75%）。',
        '调小更早压缩（更安全但更频繁）；调大省压缩次数，但有撑爆窗口的风险。',
      ),
    ),

  targetRatio: z.number()
    .min(0.05).max(0.9).step(0.05)
    .default(0.3)
    .description(
      say(
        '压缩后压到窗口的多少。',
        '0.3（即 30%）。',
        '压得狠一点能减少压缩次数（压缩要重建缓存，很贵）；压太狠会丢掉上文语境。',
      ),
    ),

  thresholdTokensOverride: z.number()
    .min(0).step(1000)
    .default(0)
    .description(
      say(
        '【仅测试用】用绝对 token 数当压缩触发线，忽略上面的百分比。',
        '保持 0。',
        '非 0 会覆盖 thresholdRatio；正常使用不要动，否则可能压缩过于频繁或从不压缩。',
      ),
    ),
});

/** 运行范围。 */

/**
 * 固定端口 + token（学 dsh-reverse-proxy-gateway）。
 *
 * 为什么不放 volatile：这两个值决定 server 的监听参数，
 * 改了必须重启进程才能生效，热改没有意义（gateway 也是这么处理的：
 * 它的 RESTART_KEYS = ['port', 'listen']）。
 */
const Server = z.object({
  enabled: z.boolean()
    .default(false)
    .description(
      say(
        '是否额外开一个独立 HTTP 服务（对外暴露健康状态）。',
        '关闭 —— 状态已经挂在 DSH 自己的 /qq-bridge/health 上，不需要额外端口。',
        '只有要给外部监控单独留入口时才开；开了要注意端口占用。',
      ),
    ),

  listen: z.string()
    .default('127.0.0.1')
    .description(
      say(
        '监听地址。',
        '127.0.0.1（只允许本机）。',
        '0.0.0.0 会暴露到局域网 —— 除非你清楚风险，否则别改。',
      ),
    ),

  port: z.number()
    .min(1024).max(65535).step(1)
    .default(3100)
    .description(
      say(
        '固定监听端口。',
        '3100。',
        '被占用会导致启动失败（只记日志，不影响 DSH）；改这个需要重启 DSH。',
      ),
    ),

  accessToken: z.string()
    .default('')
    .description(
      say(
        '固定访问 token：带 ?token=该值 可免密访问。',
        '留空（只允许本机无 token 访问）。',
        '填了就等于开了一个远程入口，务必配合 listen=127.0.0.1 或反代加 HTTPS。',
      ),
    ),

  cookieDays: z.number()
    .min(1).max(3650).step(1)
    .default(30)
    .description(
      say(
        'token 换来的 cookie 有效天数。',
        '30。',
        '只影响免密登录的时长，不改变安全模型。',
      ),
    ),
});

export const Config = z.object({
  // ⚠️ 没有「插件总开关」这个字段（2026-11-24 主人要求删掉）。
  // 装了就是为了用 —— 不想让它接管某个群，就把群从白名单里拿掉；
  // 想彻底停掉，禁用插件本身（DSH 插件页有开关）。多一个总开关只是多一个误触的地方。
  accounts: z.array(Account)
    .default([])
    .description(
      say(
        '要接管的机器人账号，每个账号一条。',
        '至少配 1 条（填 qq + 两个 tokenRef）。',
        '⚠️ 空数组 = 插件不工作。',
      ),
    )
    .extra('volatile', true),

  wake: Wake.description('唤醒判定：什么时候该说话').extra('volatile', true),

  send: Send.description('发送方式（分条 / 间隔 / 引用 / 兜底）').extra('volatile', true),

  llm: z.object({
    provider: z.string()
      .default('')
      .description(
        say(
          '用哪个 LLM 提供商。',
          '留空 —— 用 DSH 自己配置的默认提供商，跟着设置走不会打架。',
          '填了就强制用这个，可能和 DSH 设置页里选的不一致。',
        ),
      ),
    model: z.string()
      .default('')
      .description(
        say(
          '用哪个模型。',
          '留空 —— 用 DSH 默认（通常是 deepseek-flash，快且有视觉）。',
          '换模型会改变语气和速度；选没有视觉的模型不影响聊天，只影响表情标注。',
        ),
      ),
    reasoningEffort: z.string()
      .default('off')
      .description(
        say(
          '推理强度。',
          'off —— 群里聊天不需要推理链。',
          '开了只会更慢更贵，回复还容易变成「分析式」的腔调。',
        ),
      ),
    agentPreset: z.string()
      .default('')
      .description(
        say(
          '指定一个固定的 preset id。',
          '留空 —— 插件按账号自动注册（推荐）。',
          '留空才能让每个账号有不同工具集；填了就所有账号共用一个。',
        ),
      ),
    personaPrefix: z.string()
      .default('')
      .description(
        say(
          '全局人设正文。这是「像不像群友」最关键的一项。',
          '留空 —— 有内置兜底人设（约 560 字）。',
          '写太满会只剩念稿；留口气更自然。账号级 personPrefix 可覆盖它。',
        ),
      ),
  }).description('模型选择').extra('volatile', true),

  /**
   * 人设卡（010 REQ-4 / REQ-5）。
   *
   * 只放**一个**字段：全局默认用哪张卡。
   * 「账号级指定」在 `accounts[].personaCard` 里，因为那是 per-account 的。
   *
   * ⚠️ 五层优先级见 `src/persona-pick.js`：
   *   ① accounts[].personaCard → ② persona.defaultName → ③ 目录里恰好 1 张
   *   → ④ llm.personaPrefix → ⑤ 内置 DEFAULT_PERSONA
   *
   * 留空的语义很重要：**不是「不用人设」**，而是「交给下一层」。
   * 目录里只有一张时自动用它（不被逼着再点一次）；多于一张又不选就走内置 ——
   * 宁可用中性人设，也不要让人以为在用 A 其实在用 B。
   */
  persona: z.object({
    defaultName: z.string()
      .default('')
      .description(
        say(
          '默认用哪张人设卡。',
          '留空 —— 只有一张时自动用那张；多张时必须选一张。',
          '多张又没选的话会用内置中性人设（免得你以为在用 A 其实在用 B）。',
        ),
      ),
  }).description('人设卡').extra('volatile', true),

  snowluma: SnowLuma,

  quick: Quick.description('快问快答（1 token 决定 复读/表情分类/回复）').extra('volatile', true),

  /**
   * 关注期（2026-12-08）。
   *
   * 被叫到之后**继续盯着群聊**，期间按「每 30 秒 或 5 句」批量跑一次
   * 快问快答判断「这些话是不是在说我」，是就接话。
   *
   * 为什么必须批量：群里一分钟几十条，逐条问会把钱烧穿；
   * 批量后上限 2 次/分钟，10 分钟窗口最多 20 次，成本可预期。
   */
  attention: z
    .object({
      enabled: z
        .boolean()
        .default(true)
        .description(
          say(
            '被叫到之后继续关注群聊，判断到在说自己就接话。',
            '开启 —— 否则它只在自己被 @ 的那一秒存在，之后别人聊到它全不知道。',
            '关掉 = 回到「每条消息独立判定」，只在 @/叫名字/关键词时说话。',
          ),
        ),
      windowMs: z
        .number()
        .min(60000)
        .max(3600000)
        .step(60000)
        .default(600000)
        .description(
          say(
            '关注期多长（毫秒），从**最后一次被叫到或自己说话**起算。',
            '600000（10 分钟）。',
            '调长 = 话题延续更久，但每条消息都可能花钱；调短 = 聊到一半就掉了。',
          ),
        ),
      batchMs: z
        .number()
        .min(5000)
        .max(300000)
        .step(1000)
        .default(30000)
        .description(
          say(
            '攒多久至少判断一次（毫秒）。和下面的句数**先到先触发**。',
            '30000（30 秒）—— 相当于关注期内的判断频率上限是 2 次/分钟。',
            '调小 = 更跟手、更贵；调大 = 更省钱、更容易漏接。',
          ),
        ),
      batchCount: z
        .number()
        .min(1)
        .max(50)
        .step(1)
        .default(5)
        .description(
          say(
            '攒够几条就立刻判断一次。和上面的时间**先到先触发**。',
            '5 —— 群里聊得密的时候，5 条基本就是几十秒。',
            '调小 = 更敏感；调大 = 更迟钝但省。',
          ),
        ),
      context: z
        .number()
        .min(1)
        .max(20)
        .step(1)
        .default(5)
        .description(
          say(
            '判断时带几条上文（条）。',
            '5 —— 主人指定的。',
            '调大能提供更多语境，但每次判断的输入 token 也线性增加。',
          ),
        ),
      timeoutMs: z
        .number()
        .min(500)
        .max(15000)
        .step(500)
        .default(4000)
        .description(
          say(
            '这次判断的超时（毫秒）。超时就当「无关」，不接话。',
            '4000。',
            '超时宁可沉默 —— 卡住比漏接一句更糟。',
          ),
        ),
    })
    .description('关注期（被叫到后继续盯群，判断到在说自己就接话）')
    .extra('volatile', true),

  repeat: Repeat.description('复读（跟风重复别人那句话）').extra('volatile', true),

  tools: Tools.description('工具可见性（默认零工具）').extra('volatile', true),

  emergency: Emergency.description('故障通知').extra('volatile', true),

  context: Context.description('上下文压缩').extra('volatile', true),


  server: Server.description('固定端口与访问令牌（改了需重启 DSH）'),

  /**
   * 表情系统（2026-11-24，007 REQ-10）。
   *
   * `visionProvider` / `visionModel` 是**专门给表情标注用的模型**：
   * 聊天要快、要便宜，表情标注要能看图、量大、一次性，两者不该共用。
   * 留空则回退到 llm.provider / llm.model，保持「不配也能跑」。
   */
  sticker: z.object({
    enabled: z.boolean()
      .default(false)
      .description(
        say(
          '表情系统总开关（P1，依赖 005 的表情库）。',
          '先关闭 —— 表情库还没建起来时开着也没图可发。',
          '开启后模型能在合适时发表情；数据在本地 SQLite，不上传。',
        ),
      ),
    rate: z.number()
      .min(0).max(1).step(0.01)
      .default(0.05)
      .description(
        say(
          '发消息时顺便带个表情的频率（0~1）。',
          '0.05，即 5%（大约每 20 条带 1 次）。',
          '调高更活泼但容易刷屏；填 0 = 从不发表情。',
        ),
      ),
    cooldownMs: z.number()
    .min(0).max(600000).step(1000)
    .default(60000)
    .description(
      say(
        '两次发表情之间至少隔多久（毫秒）。',
        '60000，即 1 分钟。',
        '防止连着刷图 —— 频率是掷骰子，连中两次也只会被这里挡住。填 0 = 不冷却。',
      ),
    ),
  visionProvider: z.string()
      .default('')
      .description(
        say(
          '表情标注用哪个提供商。',
          '留空 —— 跟聊天模型一样。',
          '单独填可以「聊天用便宜模型、标注用视觉模型」，互不影响。',
        ),
      ),
    visionModel: z.string()
      .default('')
      .description(
        say(
          '表情标注用哪个模型（必须能看图）。',
          '留空 —— 跟聊天模型一样。',
          '⚠️ 选了不支持图片的模型，「重建描述」按钮就不会出现（选了就是不重构）。',
        ),
      ),
    lexiconGroup: z.string()
      .default('abstract')
      .description(
        say(
          '分类组别：用哪一套分类体系。',
          'abstract（抽象话：典孝急乐绷麻草）—— 玩梗群用。',
          '共 5 套可选：abstract / emotion（日常情绪）/ work（职场摸鱼）/' +
            'gaming（游戏开黑）/ anime（二次元）。' +
            '换组别后旧标签会失效，需要点一次「重建分类」重算。',
        ),
      ),
  }).description('表情系统（含独立的表情标注模型与分类组别）').extra('volatile', true),
});

export default Config;
