// 配置 schema。所有字段都带中文说明 —— 这是 007「从 JSON 到人话」的落点：
// 说明文字会直接渲染进 DSH 设置页，用户不该为了改一个概率去翻文档。
//
// `.extra('volatile', true)` 是 DSH 的「可在设置页热改」标记（不能用 `.volatile()`，
// 那条语法糖只存在于 DSH 自带那份 schemastery）。
import z from '@deepseek-ai/schemastery';

const VOLATILE = { extra: { volatile: true } };

/** 一个机器人的连接参数。P0 只支持单账号，多账号是 P2。 */
const Account = z.object({
  qq: z.string(),
  nickname: z.string(),

  wsUrl: z.string()
    .default('ws://127.0.0.1:3001')
    .description('SnowLuma 的 WebSocket 地址。默认 3001 端口。'),

  httpUrl: z.string()
    .default('http://127.0.0.1:3000')
    .description('SnowLuma 的 HTTP 地址。默认 3000 端口，发消息走这里。'),

  accessToken: z.string()
    .default('')
    .description('SnowLuma 的【HTTP】accessToken。注意：HTTP 和 WS 是两个不同的 token，别填混。'),

  homeDir: z.string()
    .default('')
    .description('SnowLuma 安装目录（含 config/onebot_<QQ号>.json）。填了就能自动发现 WS token。'),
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
    .description('要接管的机器人账号。P0 只用第一个。')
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
  }).description('模型选择').extra('volatile', true),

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

  runtime: z.object({
    groupAllow: z.array(z.string())
      .default([])
      .description('允许接管的群号。留空表示不接管任何群（安全默认）。'),
    ownerQQ: z.string()
      .default('')
      .description('主人 QQ 号。只用于日志标记，不影响权限。'),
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
});

export default Config;
