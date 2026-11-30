// src/demo/tui-search-demo.tsx
import React, { useState, useEffect } from 'react';
import { render, Box, Text } from 'ink';
import TextInput from 'ink-text-input';
import { createDeepSeekModelClient } from '../core/llm/deepseek.js';
import { createAllToolsRegistry } from '../core/tools/index.js';
import { runAgentLoop } from '../core/agent-loop/fork.js';
import { createSessionContext } from '../core/session/context.js';
import type { Context } from '@deepseek-ai/cordis';

const App = () => {
  const [query, setQuery] = useState('');
  const [history, setHistory] = useState<{type: string, text: string}[]>([]);
  const [thinking, setThinking] = useState(false);
  const [status, setStatus] = useState('初始化中...');
  const [answer, setAnswer] = useState('');

  const [ctx, setCtx] = useState<Context | null>(null);
  const [model] = useState(() => createDeepSeekModelClient({ model: 'deepseek-flash' }));
  const [tools] = useState(() => createAllToolsRegistry());

  useEffect(() => {
    createSessionContext().then((res) => {
      setCtx(res as Context);
      setStatus('就绪');
    }).catch((err) => {
      setStatus('初始化失败');
      setHistory(prev => [...prev, { type: 'error', text: `❌ 初始化异常: ${err.message}` }]);
    });
  }, []);

  const handleSubmit = async (text: string) => {
    if (!text.trim() || !ctx) return;
    
    // 👇 历史记录加上 .slice(-15) 防止屏幕被撑爆
    setHistory(prev => [...prev, { type: 'user', text: `> ${text}` }].slice(-15));
    setQuery('');
    setThinking(true);
    setStatus('思考中...');
    setHistory(prev => [...prev, { 
      type: 'tool', 
      text: `⏳ 正在连接模型进行推理...` 
    }].slice(-15));
    setAnswer('');

    try {
      // @ts-ignore
      const session = ctx.sessions.create();
      session.append({ role: 'user', content: text });

      const result = await runAgentLoop(session, {
        model,
        tools: tools as any,
        onEvent: (event: any) => {
          if (event.type === 'tool_call_start') {
            setStatus(`执行工具: ${event.call.function.name}`);
            // 👇 加上 .slice(-15)
            setHistory(prev => [...prev, { 
                type: 'tool', 
                text: `● ${event.call.function.name} ${event.call.function.arguments}` 
            }].slice(-15));
          } else if (event.type === 'tool_call_end') {
            // fork.ts 发出的是 record，耗时字段是 record.durationMs（不是 event.duration）
            const ms = event.record?.durationMs ?? 0;
         setHistory(prev => [...prev, { 
             type: 'result', 
             text: `  ↳ 完成 · ${ms} ms` 
         }].slice(-15));
          }
        }
      });

      // 👇 最终答案截断，防止模型写出小作文把界面覆盖
      const content = result.content || '没有内容';
      const MAX_CHARS = 800; // 你可以根据终端大小调整这个字数限制
      if (content.length > MAX_CHARS) {
        setAnswer(content.slice(0, MAX_CHARS) + '\n\n...(内容过长，已截断显示)');
      } else {
        setAnswer(content);
      }
      
      setStatus('就绪');
    } catch (e: any) {
      setHistory(prev => [...prev, { type: 'error', text: `❌ 异常: ${e.message}` }].slice(-15));
      setStatus('异常');
    } finally {
      setThinking(false);
    }
  };

  return (
    <Box flexDirection="column" paddingX={1} paddingY={0}>
      {/* 顶部 ASCII Logo */}
      <Text color="cyan" bold>DDDD   SSSS   H   H</Text>
      <Text color="cyan" bold>D   D  S      H   H</Text>
      <Text color="cyan" bold>D   D   SSS   HHHHH</Text>
      <Text color="cyan" bold>D   D      S  H   H</Text>
      <Text color="cyan" bold>DDDD   SSSS   H   H</Text>
      
      <Box marginY={1}>
        <Text color="white" bold>agent-harness</Text>
      </Box>
      <Text color="gray">/help 帮助 · Esc 取消 · Ctrl+C 取消或退出</Text>

      {/* 虚线分隔 */}
      <Box marginY={1}>
         <Text color="gray" dimColor>{'─'.repeat(80)}</Text>
      </Box>

      {/* 聊天历史区 */}
      <Box flexDirection="column" marginBottom={1}>
        {history.map((item, i) => (
          <Box key={i} marginBottom={0}>
            {item.type === 'user' && <Text color="cyan">{item.text}</Text>}
            {item.type === 'tool' && <Text color="yellow">{item.text}</Text>}
            {item.type === 'result' && <Text color="green">{item.text}</Text>}
            {item.type === 'error' && <Text color="red">{item.text}</Text>}
          </Box>
        ))}
      </Box>

      {answer && (
        <Box marginBottom={1} flexDirection="column">
          <Text>{answer}</Text>
        </Box>
      )}

      {!thinking && ctx && (
        <Box>
          <Text color="cyan">{'> '}</Text>
          <TextInput value={query} onChange={setQuery} onSubmit={handleSubmit} placeholder="输入..." />
        </Box>
      )}

      {thinking && (
        <Box>
          <Text color="yellow">⏳ {status}...</Text>
        </Box>
      )}

      {/* 虚线分隔 */}
      <Box marginY={1}>
         <Text color="gray" dimColor>{'─'.repeat(80)}</Text>
      </Box>

      {/* 底部状态栏 */}
      <Box paddingX={0} justifyContent="space-between">
        <Text color="gray">deepseek/deepseek-flash · {status}</Text>
        <Text color="gray">就绪 · 待处理 0</Text>
      </Box>
      {/* 模拟 Session 路径 */}
      <Text color="gray" dimColor>❯ session: ~/autodl-tmp/agent-harness/sessions/active.jsonl</Text>
      
    </Box>
  );
};

render(<App />);