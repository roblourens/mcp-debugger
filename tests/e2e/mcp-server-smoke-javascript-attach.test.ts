import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { spawn, type ChildProcessWithoutNullStreams } from 'child_process';
import { readFile } from 'fs/promises';
import { existsSync } from 'fs';
import net from 'net';
import path from 'path';
import { fileURLToPath } from 'url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { parseSdkToolResult, type ParsedToolResult } from './smoke-test-utils.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '../..');
const TARGET_PATH = path.join(ROOT, 'tests', 'fixtures', 'javascript', 'attach_target.js');

async function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close(() => reject(new Error('Unable to allocate a TCP port')));
        return;
      }
      const port = address.port;
      server.close(() => resolve(port));
    });
  });
}

function waitForStream(stream: NodeJS.ReadableStream, pattern: RegExp, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    let buffer = '';
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`Timed out waiting for ${pattern}. Output: ${buffer.slice(-1000)}`));
    }, timeoutMs);

    const cleanup = () => {
      clearTimeout(timer);
      stream.off('data', onData);
    };

    const onData = (chunk: Buffer | string) => {
      buffer += chunk.toString();
      if (pattern.test(buffer)) {
        cleanup();
        resolve();
      }
    };

    stream.on('data', onData);
  });
}

async function findBreakpointLine(): Promise<number> {
  const content = await readFile(TARGET_PATH, 'utf8');
  const lines = content.split(/\r?\n/);
  const index = lines.findIndex(line => line.includes('BREAKPOINT_MARKER'));
  if (index === -1) {
    throw new Error('Missing BREAKPOINT_MARKER in attach target fixture');
  }
  return index + 1;
}

async function waitForSessionState(
  client: Client,
  sessionId: string,
  expectedState: string,
  timeoutMs: number
): Promise<ParsedToolResult> {
  const start = Date.now();
  let lastResult: ParsedToolResult | undefined;

  while (Date.now() - start < timeoutMs) {
    const result = await client.callTool({ name: 'list_debug_sessions', arguments: {} });
    const parsed = parseSdkToolResult(result);
    const sessions = parsed.sessions;
    if (Array.isArray(sessions)) {
      const session = sessions.find((candidate): candidate is ParsedToolResult => {
        return typeof candidate === 'object' && candidate !== null && (candidate as ParsedToolResult).id === sessionId;
      });
      if (session) {
        lastResult = session;
        if (session.state === expectedState) {
          return session;
        }
      }
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }

  throw new Error(`Timed out waiting for session ${sessionId} to become ${expectedState}. Last state: ${String(lastResult?.state)}`);
}

describe('JavaScript Attach Smoke Test', () => {
  let mcpClient: Client | null = null;
  let transport: StdioClientTransport | null = null;
  let sessionId: string | null = null;
  let targetProcess: ChildProcessWithoutNullStreams | null = null;

  beforeAll(async () => {
    const cliEntry = path.join(ROOT, 'packages', 'mcp-debugger', 'dist', 'cli.mjs');
    if (!existsSync(cliEntry)) {
      throw new Error(`mcp-debugger CLI bundle missing at ${cliEntry}. Build the package before running this test.`);
    }

    transport = new StdioClientTransport({
      command: process.execPath,
      args: [cliEntry, 'stdio', '--log-level', 'info'],
      env: {
        ...process.env,
        NODE_ENV: 'test'
      }
    });

    mcpClient = new Client({
      name: 'js-attach-smoke-client',
      version: '1.0.0'
    }, {
      capabilities: {}
    });

    await mcpClient.connect(transport);
  }, 30000);

  afterEach(async () => {
    if (sessionId && mcpClient) {
      try {
        await mcpClient.callTool({ name: 'close_debug_session', arguments: { sessionId } });
      } catch {
        // Session may already be closed.
      }
      sessionId = null;
    }

    if (targetProcess && !targetProcess.killed) {
      targetProcess.kill('SIGTERM');
    }
    targetProcess = null;
  });

  afterAll(async () => {
    if (mcpClient) {
      await mcpClient.close();
    }
    if (transport) {
      await transport.close();
    }
  });

  it('attaches to a Node inspector target and routes DAP requests to the runtime', async () => {
    const inspectorPort = await findFreePort();
    targetProcess = spawn(process.execPath, [`--inspect=${inspectorPort}`, TARGET_PATH], {
      cwd: ROOT,
      env: { ...process.env, NODE_ENV: 'test' },
      stdio: ['ignore', 'pipe', 'pipe']
    });

    await Promise.all([
      waitForStream(targetProcess.stderr, /Debugger listening on ws:\/\/127\.0\.0\.1:/, 10000),
      waitForStream(targetProcess.stdout, /attach target ready/, 10000)
    ]);

    const createResult = await mcpClient!.callTool({
      name: 'create_debug_session',
      arguments: {
        language: 'javascript',
        name: 'js-attach-smoke'
      }
    });
    sessionId = parseSdkToolResult(createResult).sessionId as string;

    const attachResult = await mcpClient!.callTool({
      name: 'attach_to_process',
      arguments: {
        sessionId,
        host: '127.0.0.1',
        port: inspectorPort,
        stopOnEntry: false,
        sourcePaths: [path.dirname(TARGET_PATH)]
      }
    });
    const attachResponse = parseSdkToolResult(attachResult);
    expect(attachResponse).toEqual(expect.objectContaining({ success: true, state: 'running' }));

    const threadsResult = await mcpClient!.callTool({ name: 'list_threads', arguments: { sessionId } });
    const threadsResponse = parseSdkToolResult(threadsResult);
    expect(threadsResponse.success).toBe(true);
    expect(Array.isArray(threadsResponse.threads)).toBe(true);
    expect((threadsResponse.threads as unknown[]).length).toBeGreaterThan(0);

    const pauseResult = await mcpClient!.callTool({
      name: 'pause_execution',
      arguments: { sessionId }
    });
    expect(parseSdkToolResult(pauseResult).success).toBe(true);
    await waitForSessionState(mcpClient!, sessionId, 'paused', 10000);

    const stackResult = await mcpClient!.callTool({
      name: 'get_stack_trace',
      arguments: { sessionId, includeInternals: false }
    });
    const stackResponse = parseSdkToolResult(stackResult);
    expect(Array.isArray(stackResponse.stackFrames)).toBe(true);
    expect((stackResponse.stackFrames as unknown[]).length).toBeGreaterThan(0);

    const breakpointLine = await findBreakpointLine();
    const breakpointResult = await mcpClient!.callTool({
      name: 'set_breakpoint',
      arguments: { sessionId, file: TARGET_PATH, line: breakpointLine }
    });
    expect(parseSdkToolResult(breakpointResult)).toEqual(
      expect.objectContaining({ success: true, verified: true })
    );

    const continueResult = await mcpClient!.callTool({
      name: 'continue_execution',
      arguments: { sessionId }
    });
    expect(parseSdkToolResult(continueResult).success).toBe(true);
  }, 90000);
});