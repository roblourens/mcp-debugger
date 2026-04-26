import { describe, it, expect, beforeEach, vi } from 'vitest';
import { JavascriptDebugAdapter } from '../../src/index.js';
import type { AdapterDependencies, GenericAttachConfig, GenericLaunchConfig } from '@debugmcp/shared';

const deps = {
  logger: {
    info: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    warn: vi.fn()
  }
} as unknown as AdapterDependencies;

describe('JavascriptDebugAdapter browser configuration passthrough', () => {
  let adapter: JavascriptDebugAdapter;

  beforeEach(() => {
    vi.clearAllMocks();
    adapter = new JavascriptDebugAdapter(deps);
  });

  it('normalizes legacy Chrome launch configs for js-debug', async () => {
    const config = {
      type: 'chrome',
      request: 'launch',
      runtimeExecutable: '/repo/scripts/code.sh',
      runtimeArgs: [
        '--remote-debugging-port=9233',
        '--user-data-dir=/tmp/code-oss-mcp-debugger-test'
      ],
      env: {
        VSCODE_EXTHOST_WILL_SEND_SOCKET: null,
        VSCODE_SKIP_PRELAUNCH: '1'
      },
      port: 9233,
      webRoot: '/repo',
      pauseForSourceMap: false,
      sourceMaps: true,
      outFiles: ['/repo/out/**/*.js'],
      resolveSourceMapLocations: ['/repo/out/**/*.js']
    } as unknown as GenericLaunchConfig;

    const cfg = await adapter.transformLaunchConfig(config);

    expect(cfg).toMatchObject({
      type: 'pwa-chrome',
      request: 'launch',
      runtimeExecutable: '/repo/scripts/code.sh',
      runtimeArgs: [
        '--remote-debugging-port=9233',
        '--user-data-dir=/tmp/code-oss-mcp-debugger-test'
      ],
      env: {
        VSCODE_EXTHOST_WILL_SEND_SOCKET: null,
        VSCODE_SKIP_PRELAUNCH: '1'
      },
      port: 9233,
      webRoot: '/repo',
      pauseForSourceMap: false,
      sourceMaps: true,
      outFiles: ['/repo/out/**/*.js'],
      resolveSourceMapLocations: ['/repo/out/**/*.js']
    });
    expect(cfg.type).not.toBe('pwa-node');
    expect(cfg.env).not.toHaveProperty('NODE_ENV');
  });

  it('transforms JavaScript attach configs for js-debug', () => {
    const config: GenericAttachConfig = {
      request: 'attach',
      type: 'chrome',
      host: '127.0.0.1',
      port: 9233,
      attachSimplePort: 9233,
      continueOnAttach: false
    };

    const cfg = adapter.transformAttachConfig(config);

    expect(cfg).toMatchObject({
      type: 'pwa-chrome',
      request: 'attach',
      address: '127.0.0.1',
      host: '127.0.0.1',
      port: 9233,
      attachSimplePort: 9233,
      continueOnAttach: false,
      attachExistingChildren: true
    });
  });

  it('normalizes legacy Node attach configs for js-debug', () => {
    const config: GenericAttachConfig = {
      request: 'attach',
      type: 'node',
      port: 5870
    };

    const cfg = adapter.transformAttachConfig(config);

    expect(cfg).toMatchObject({
      type: 'pwa-node',
      request: 'attach',
      port: 5870
    });
  });
});
