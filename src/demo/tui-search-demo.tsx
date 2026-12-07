// src/demo/tui-search-demo.tsx
//
// 联网搜索 TUI（Ink + React）。
//
// 交互：输入问题回车 -> Agent 自动搜索/抓取 -> 显示带来源的回答。
// 命令：/help 帮助  /clear 清屏  /backend 查看搜索后端  Ctrl+C 退出
//
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { render, Box, Text, Static, useApp, useInput } from 'ink';
import TextInput from 'ink-text-input';
import { createDeepSeekModelClient } from '../core/llm/deepseek.js';
import { createAllToolsRegistry, describeSearchBackend } from '../core/tools/index.js';
import { runAgentLoop } from '../core/agent-loop/fork.js';
import { createSessionContext } from '../core/session/context.js';
import { closeBrowser } from '../core/tools/websearch.js';
import type { Context } from '@deepseek-ai/cordis';

/** 模型名可通过环境变量覆盖（联网搜索工具仅支持 deepseek-flash） */
const MODEL = process.env.DEEPSEEK_MODEL ?? 'deepseek-flash';

/** 历史记录条目 */
type Line = {
  id: number;
  kind: 'user' | 'tool' | 'toolResult' | 'answer' | 'error' | 'info';
  text: string;
};

/** 一个极简 spinner，让「思考中」不那么呆板 */
const FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];

const useSpinner = (active: boolean): string => {
  const [index, setIndex] = useState(0);
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setIndex((i) => (i + 1) % FRAMES.length), 80);
    return () => clearInterval(timer);
  }, [active]);
  return FRAMES[index];
};

/** 把工具参数压缩成一行，避免长 JSON 撑爆布局 */
const previewArgs = (raw: string): string => {
  try {
    const parsed = JSON.parse(raw || '{}');
    const entries = Object.entries(parsed).map(([k, v]) => `${k}=${String(v)}`);
    const text = entries.join(', ');
    return text.length > 60 ? `${text.slice(0, 60)}…` : text;
  } catch {
    return raw.slice(0, 60);
  }
};

const App: React.FC = () => {
  const { exit } = useApp();
  const [ctx, setCtx] = useState<Context | null>(null);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('初始化中');
  const [lines, setLines] = useState<Line[]>([]);

  const model = useMemo(() => createDeepSeekModelClient({ model: MODEL }), []);
  const tools = useMemo(() => createAllToolsRegistry(), []);
  const spinner = useSpinner(busy);
  const backend = useMemo(() => describeSearchBackend(), []);

  const push = useCallback((kind: Line['kind'], text: string) => {
    setLines((prev) => [...prev, { id: prev.length + 1, kind, text }]);
  }, []);

  useEffect(() => {
    createSessionContext()
      .then((res) => {
        setCtx(res as Context);
        setStatus('就绪');
        push('info', `模型 ${MODEL} · ${backend}`);
      })
      .catch((err: Error) => {
        setStatus('初始化失败');
        push('error', `初始化异常：${err.message}`);
      });
  }, [backend, push]);

  // Ctrl+C 退出时顺带关掉复用的浏览器，避免残留进程
  useInput((_input, key) => {
    if (key.ctrl && _input === 'c') {
      void closeBrowser().finally(() => exit());
    }
  });

  const handleSubmit = useCallback(
    async (raw: string) => {
      const text = raw.trim();
      if (!text || busy || !ctx) return;

      // ---- 内置命令 ----
      if (text === '/help') {
        setInput('');
        push('info', '直接输入问题即可。命令：/help 帮助 · /clear 清屏 · /backend 搜索后端 · Ctrl+C 退出');
        return;
      }
      if (text === '/clear') {
        setInput('');
        setLines([]);
        return;
      }
      if (text === '/backend') {
        setInput('');
        push('info', backend);
        return;
      }

      setInput('');
      setBusy(true);
      setStatus('思考中');
      push('user', text);

      try {
        // @ts-ignore Cordis 会话仓库
        const session = ctx.sessions.create({ model: MODEL });
        session.append({ role: 'user', content: text });

        const result = await runAgentLoop(session, {
          model,
          tools,
          onEvent: (event) => {
            switch (event.type) {
              case 'step_start':
                setStatus(`第 ${event.step} 步`);
                break;
              case 'tool_call_start':
                setStatus(`调用 ${event.call.function.name}`);
                push('tool', `${event.call.function.name}(${previewArgs(event.call.function.arguments)})`);
                break;
              case 'tool_call_end': {
                const ms = event.record?.durationMs ?? 0;
                const ok = event.record?.status === 'success';
                push(
                  'toolResult',
                  `${ok ? '✓' : '✗'} ${event.record?.name ?? ''} · ${ms}ms · ${
                    ok ? `${event.record?.result?.length ?? 0} 字符` : event.record?.error ?? '失败'
                  }`,
                );
                break;
              }
              case 'max_steps':
                push('error', '已达到最大循环步数，回答可能不完整');
                break;
              default:
                break;
            }
          },
        });

        if (result.content) {
          push('answer', result.content);
        } else {
          push('error', result.error ?? '模型没有返回内容');
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        push('error', `执行失败：${message}`);
      } finally {
        setBusy(false);
        setStatus('就绪');
      }
    },
    [backend, busy, ctx, model, push, tools],
  );

  const colorOf = (kind: Line['kind']): string => {
    switch (kind) {
      case 'user':
        return 'cyan';
      case 'tool':
        return 'yellow';
      case 'toolResult':
        return 'green';
      case 'answer':
        return 'white';
      case 'error':
        return 'red';
      default:
        return 'gray';
    }
  };

  const prefixOf = (kind: Line['kind']): string => {
    switch (kind) {
      case 'user':
        return '❯ ';
      case 'tool':
        return '  ⚙ ';
      case 'toolResult':
        return '  ↳ ';
      case 'error':
        return '  ✗ ';
      default:
        return '  ';
    }
  };

  return (
    <Box flexDirection="column">
      {/* 头部 */}
      <Box borderStyle="round" borderColor="magenta" paddingX={1} flexDirection="column">
        <Text bold color="magenta">
          ◆ DeepSeek Search Harness
        </Text>
        <Text dimColor>
          模型 {MODEL} · {backend}
        </Text>
      </Box>

      {/* 历史记录：一个 Static 只增不重绘，长对话也不闪烁 */}
      <Box flexDirection="column" marginTop={1}>
        <Static items={lines}>
          {(item) => (
            <Box key={item.id}>
              <Text color={colorOf(item.kind)} dimColor={item.kind === 'info'}>
                {prefixOf(item.kind)}
                {item.text}
              </Text>
            </Box>
          )}
        </Static>
      </Box>

      {/* 输入区 */}
      <Box marginTop={1} borderStyle="round" borderColor={busy ? 'gray' : 'cyan'} paddingX={1}>
        {busy ? (
          <Text color="yellow">
            {spinner} {status}…
          </Text>
        ) : (
          <>
            <Text color="cyan" bold>
              ❯{' '}
            </Text>
            <TextInput
              value={input}
              onChange={setInput}
              onSubmit={handleSubmit}
              placeholder={ctx ? '输入你的问题，回车发送…' : '正在初始化…'}
            />
          </>
        )}
      </Box>

      {/* 底部状态栏 */}
      <Box justifyContent="space-between" paddingX={1} marginTop={0}>
        <Text dimColor>
          {busy ? `${spinner} ${status}` : `● ${status}`}
        </Text>
        <Text dimColor>{lines.length} 条记录 · Ctrl+C 退出</Text>
      </Box>
    </Box>
  );
};

render(<App />);