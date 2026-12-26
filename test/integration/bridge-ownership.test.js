const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const childProcess = require("node:child_process");
const { Disposable } = require("lumine");

describe("terminal-spawn bridge provider ownership", () => {
  let main;
  const providers = [];
  const provide = (bridge) => {
    const provider = lumine.packages.serviceHub.provide("mcp.bridge", "1.1.0", bridge);
    providers.push(provider);
    return provider;
  };

  beforeEach(async (t) => {
    t.mock.method(childProcess, "exec", () => ({}));

    main = (await lumine.packages.activatePackage("terminal-spawn")).mainModule;
  });

  afterEach(async () => {
    while (providers.length) providers.pop().dispose();
    await lumine.packages.deactivatePackage("terminal-spawn");
  });

  it("retains a shared bridge payload until its last actual provider edge is released", async () => {
    const bridge = { getBridgePortWhenReady: () => Promise.resolve(43123) };
    const first = provide(bridge);
    provide(bridge);
    first.dispose();
    await main.spawnCommand("test-command", "test-directory");
    assert.equal(main.mcpBridge, bridge);
    assert.equal(childProcess.exec.mock.calls.at(-1).arguments[1].env.LUMINE_BRIDGE_PORT, "43123");
  });

  it("restores an older connected provider when a replacement disappears", async () => {
    const older = { getBridgePortWhenReady: () => Promise.resolve(43124) };
    const newer = { getBridgePortWhenReady: () => Promise.resolve(43125) };
    provide(older);
    const replacement = provide(newer);
    assert.equal(main.mcpBridge, newer);
    replacement.dispose();
    await main.spawnCommand("test-command", "test-directory");
    assert.equal(main.mcpBridge, older);
    assert.equal(childProcess.exec.mock.calls.at(-1).arguments[1].env.LUMINE_BRIDGE_PORT, "43124");
  });

  it("does not let an old manual lease clear a reconsumed current activation", async () => {
    const bridge = { getBridgePortWhenReady: () => Promise.resolve(43126) };
    const old = main.consumeMcpBridge(bridge);
    await lumine.packages.deactivatePackage("terminal-spawn");
    main = (await lumine.packages.activatePackage("terminal-spawn")).mainModule;
    const current = main.consumeMcpBridge(bridge);
    try {
      old.dispose();
      await main.spawnCommand("test-command", "test-directory");
      assert.equal(main.mcpBridge, bridge);
      assert.equal(
        childProcess.exec.mock.calls.at(-1).arguments[1].env.LUMINE_BRIDGE_PORT,
        "43126",
      );
    } finally {
      old.dispose();
      current.dispose();
    }
  });

  it("does not publish a bridge through a retained callback after retirement or a new activation", async () => {
    const retained = main.consumeMcpBridge.bind(main);
    const bridge = { getBridgePortWhenReady: () => Promise.resolve(43127) };
    await lumine.packages.deactivatePackage("terminal-spawn");
    const inactive = retained(bridge);
    assert.equal(main.mcpBridge, null);
    main = (await lumine.packages.activatePackage("terminal-spawn")).mainModule;
    const currentBridge = main.mcpBridge;
    const stale = retained(bridge);
    assert.equal(main.mcpBridge, currentBridge);
    inactive.dispose();
    stale.dispose();
  });

  it("does not execute a pending command or a retained service after reactivation", async () => {
    const port = Promise.withResolvers();
    main.consumeMcpBridge({ getBridgePortWhenReady: () => port.promise });
    const retired = main.provideTerminalSpawn();
    const pending = main.spawnCommand("test-command", "test-directory");
    main.deactivate();
    main.activate();
    await pending;
    await retired.open(__dirname);
    port.resolve(43123);
    assert.equal(childProcess.exec.mock.callCount(), 0);
  });

  it("switches pending launches to the live provider without waiting for the retired one", async () => {
    const old = Promise.withResolvers();
    main.consumeMcpBridge({ getBridgePortWhenReady: () => old.promise });
    const first = main.spawnCommand("first", "test-directory");
    const second = main.spawnCommand("second", "test-directory");
    main.consumeMcpBridge({ getBridgePortWhenReady: () => Promise.resolve(43124) });
    await Promise.all([first, second]);
    old.resolve(43123);
    assert.equal(childProcess.exec.mock.callCount(), 2);
    for (const [, { env }] of childProcess.exec.mock.calls.map((call) => call.arguments)) {
      assert.equal(env.LUMINE_BRIDGE_PORT, "43124");
    }
  });

  it("launches without the retired port when the last provider disappears", async () => {
    const port = Promise.withResolvers();
    const provider = main.consumeMcpBridge({ getBridgePortWhenReady: () => port.promise });
    const pending = main.spawnCommand("test-command", "test-directory");
    port.resolve(43125);
    provider.dispose();
    await pending;
    assert.equal(childProcess.exec.mock.callCount(), 1);
    assert.equal(
      childProcess.exec.mock.calls.at(-1).arguments[1].env.LUMINE_BRIDGE_PORT,
      undefined,
    );
  });

  it("retires manually acquired leases with their activation", async () => {
    const lease = main.consumeMcpBridge({ getBridgePortWhenReady: () => Promise.resolve(43128) });
    await lumine.packages.deactivatePackage("terminal-spawn");
    assert.equal(lease.disposed, true);
  });

  it("preserves a replacement activation created by an owned cleanup callback", async () => {
    const bridge = { getBridgePortWhenReady: () => Promise.resolve(43129) };
    let replacements = 0;
    main.disposables.add(
      new Disposable(() => {
        main.activate();
        main.consumeMcpBridge(bridge);
        replacements++;
      }),
    );
    main.deactivate();
    assert.equal(replacements, 1);
    assert.equal(main.mcpBridge, bridge);
    assert.equal(main.disposables.disposed, false);
    await main.spawnCommand("test-command", "test-directory");
    assert.equal(childProcess.exec.mock.calls.at(-1).arguments[1].env.LUMINE_BRIDGE_PORT, "43129");
  });
});
