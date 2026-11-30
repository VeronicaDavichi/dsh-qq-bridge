#!/usr/bin/env node
// 一个**极简的 stdio MCP 服务器**，只实现 003 真机验证需要的最小面。
//
// ## 为什么自己写，不用 `npx @modelcontextprotocol/server-filesystem`
//
// ① 那个包要联网下载（首次 1~2 分钟，CI 里还可能失败）
// ② 它会暴露 16 个工具，而我们只需要「有一个 mcp__ 前缀的工具被注册」就能验 003
// ③ 自己写的**完全确定**：工具名固定、返回固定，测试断言不用猜
//
// ## 协议要点（MCP over stdio）
//
// - JSON-RPC 2.0，**每行一条消息**（不是 LSP 那种 Content-Length 头）
// - `initialize` 必须回 `protocolVersion` / `capabilities` / `serverInfo`
// - 客户端随后发 `notifications/initialized`（通知，**不回复**）
// - `tools/list` 回 `{ tools: [...] }`
// - `tools/call` 回 `{ content: [{type:'text', text}] }`
//
// 用法（在 qqtest 的 cordis.patch.yml 里）：
//   command: node
//   args: ['E:/NodeProjects/dsh-qq-bridge/test/fixtures/fake-mcp-server.mjs']
//
// ⚠️ 这是**测试夹具**，不是产品代码。别把它接进 desktop profile。

import readline from 'node:readline';

/** 服务器自报的身份 */
const SERVER_INFO = { name: 'qq-bridge-test-fixture', version: '0.0.1' };

/** 只暴露一个工具，名字特意跟 `mcpServersOf` 的正则对得上 */
const TOOLS = [
  {
    name: 'fixture_echo',
    description: '测试夹具：原样回显你给的文本。用来验证 MCP 工具链路，不干别的。',
    inputSchema: {
      type: 'object',
      properties: { text: { type: 'string', description: '要回显的文本' } },
      required: ['text'],
    },
  },
];

let initialized = false;

function send(msg) {
  // 一行一条，stdout 只走协议内容（日志走 stderr，否则会破坏协议流）
  process.stdout.write(JSON.stringify(msg) + '\n');
}

function reply(id, result) {
  send({ jsonrpc: '2.0', id, result });
}

function replyError(id, code, message) {
  send({ jsonrpc: '2.0', id, error: { code, message } });
}

function handle(msg) {
  const { id, method, params } = msg;

  // 通知（没有 id）不需要回复
  const isNotification = id === undefined || id === null;

  switch (method) {
    case 'initialize':
      initialized = true;
      reply(id, {
        protocolVersion: params?.protocolVersion ?? '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: SERVER_INFO,
      });
      return;

    case 'notifications/initialized':
      // 纯通知，不回复
      return;

    case 'ping':
      if (!isNotification) reply(id, {});
      return;

    case 'tools/list':
      if (!isNotification) reply(id, { tools: TOOLS });
      return;

    case 'tools/call': {
      if (isNotification) return;
      const name = String(params?.name ?? '');
      if (name !== 'fixture_echo') {
        replyError(id, -32602, `未知工具：${name}`);
        return;
      }
      const text = String(params?.arguments?.text ?? '');
      reply(id, { content: [{ type: 'text', text: `echo: ${text}` }] });
      return;
    }

    default:
      if (!isNotification) replyError(id, -32601, `不支持的方法：${method}`);
  }
}

const rl = readline.createInterface({ input: process.stdin, terminal: false });
rl.on('line', (line) => {
  const t = line.trim();
  if (!t) return;
  let msg;
  try {
    msg = JSON.parse(t);
  } catch {
    // 解析失败只能忽略 —— JSON-RPC 的 Parse error 需要 id，这里没有
    process.stderr.write(`[fixture] 收到非 JSON 行：${t.slice(0, 80)}\n`);
    return;
  }
  try {
    handle(msg);
  } catch (e) {
    if (msg?.id !== undefined && msg?.id !== null) replyError(msg.id, -32603, String(e?.message ?? e));
  }
});

// 父进程关闭时安静退出
process.stdin.on('end', () => process.exit(0));
process.on('SIGTERM', () => process.exit(0));
process.on('SIGINT', () => process.exit(0));
