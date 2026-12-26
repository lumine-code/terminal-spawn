const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { isDeepStrictEqual } = require("node:util");
const path = require("path");
const childProcess = require("child_process");
const { PRESETS } = require("../../lib/presets");

describe("terminal-spawn", () => {
  let workspaceElement, mainModule, treeProviders;

  function provideTreeSelection(selectedPath, getEntryForTarget = () => null) {
    const service = {
      getEntryForTarget,
      getSelectionSnapshot: () => ({ primary: { path: selectedPath } }),
    };
    const provider = lumine.packages.serviceHub.provide("tree-view.selection", "1.0.0", service);
    treeProviders.push(provider);
    return provider;
  }

  beforeEach(async (t) => {
    treeProviders = [];
    workspaceElement = lumine.views.getView(lumine.workspace);
    globalThis.attachToDOM(workspaceElement);
    ({ mainModule } = await lumine.packages.activatePackage("terminal-spawn"));
    t.mock.method(mainModule, "spawnCommand", () => {});
    lumine.config.set("terminal-spawn.command", 'test-terminal "{cwd}"');
    lumine.config.set(
      "terminal-spawn.commandWithArgs",
      'test-terminal "{cwd}" --command "{command}"',
    );
  });

  afterEach(() => {
    for (const provider of treeProviders) provider.dispose();
  });

  it("registers its workspace commands", () => {
    const commands = lumine.commands
      .findCommands({ target: workspaceElement })
      .map((command) => command.name);
    assert.ok(commands.includes("terminal-spawn:root"));
    assert.ok(commands.includes("terminal-spawn:open"));
    assert.ok(commands.includes("terminal-spawn:list"));
  });

  describe("terminal-spawn:root", () => {
    it("uses the invoking document's project instead of a stale tree selection", async () => {
      const firstRoot = path.resolve(__dirname, "../../lib");
      const documentRoot = __dirname;
      lumine.project.setPaths([firstRoot, documentRoot]);
      provideTreeSelection(firstRoot);
      const editor = await lumine.workspace.open(__filename);

      lumine.commands.dispatch(editor.getElement(), "terminal-spawn:root");

      assert.ok(
        mainModule.spawnCommand.mock.calls.some((call) =>
          isDeepStrictEqual(call.arguments, [`test-terminal "${documentRoot}"`, documentRoot]),
        ),
      );
    });

    it("uses the selected project root instead of falling back to the first project", () => {
      const firstRoot = path.resolve(__dirname, "../../lib");
      const secondRoot = __dirname;
      lumine.project.setPaths([firstRoot, secondRoot]);
      provideTreeSelection(secondRoot);

      lumine.commands.dispatch(workspaceElement, "terminal-spawn:root");
      assert.ok(
        mainModule.spawnCommand.mock.calls.some((call) =>
          isDeepStrictEqual(call.arguments, [`test-terminal "${secondRoot}"`, secondRoot]),
        ),
      );
    });

    it("chooses the deepest containing project for the active file", async () => {
      const outerRoot = path.resolve(__dirname, "../..");
      const innerRoot = __dirname;
      lumine.project.setPaths([outerRoot, innerRoot]);
      await lumine.workspace.open(__filename);

      lumine.commands.dispatch(workspaceElement, "terminal-spawn:root");
      assert.ok(
        mainModule.spawnCommand.mock.calls.some((call) =>
          isDeepStrictEqual(call.arguments, [`test-terminal "${innerRoot}"`, innerRoot]),
        ),
      );
    });

    it("resolves the active pane item's public file path", (t) => {
      const firstRoot = path.resolve(__dirname, "../../lib");
      const secondRoot = __dirname;
      lumine.project.setPaths([firstRoot, secondRoot]);
      const activeItem = {
        getPath: () => __filename,
      };
      t.mock.method(lumine.workspace, "getActivePaneItem", () => activeItem);

      lumine.commands.dispatch(workspaceElement, "terminal-spawn:root");
      assert.ok(
        mainModule.spawnCommand.mock.calls.some((call) =>
          isDeepStrictEqual(call.arguments, [`test-terminal "${secondRoot}"`, secondRoot]),
        ),
      );
    });

    if (process.platform === "win32") {
      it("matches a project path regardless of its Windows letter case", (t) => {
        const firstRoot = path.resolve(__dirname, "../../lib");
        const secondRoot = __dirname;
        lumine.project.setPaths([firstRoot, secondRoot]);
        const activeItem = {
          buffer: { file: { path: __filename.toUpperCase() } },
          getPath: () => __filename.toUpperCase(),
        };
        t.mock.method(lumine.workspace, "getActivePaneItem", () => activeItem);

        lumine.commands.dispatch(workspaceElement, "terminal-spawn:root");
        assert.ok(
          mainModule.spawnCommand.mock.calls.some((call) =>
            isDeepStrictEqual(call.arguments, [`test-terminal "${secondRoot}"`, secondRoot]),
          ),
        );
      });
    }

    it("spawns the configured terminal at the project root", () => {
      lumine.project.setPaths([__dirname]);
      const root = lumine.project.getPaths()[0];
      lumine.commands.dispatch(workspaceElement, "terminal-spawn:root");

      const template = lumine.config.get("terminal-spawn.command");
      const expected = template.replaceAll("{cwd}", root).replaceAll("{command}", "");
      assert.ok(
        mainModule.spawnCommand.mock.calls.some((call) =>
          isDeepStrictEqual(call.arguments, [expected, root]),
        ),
      );
    });

    it("uses the platform command when the configured template is blank", () => {
      lumine.project.setPaths([__dirname]);
      lumine.config.set("terminal-spawn.command", "");

      lumine.commands.dispatch(workspaceElement, "terminal-spawn:root");

      const [command, cwd] = mainModule.spawnCommand.mock.calls.at(-1).arguments;
      // Linux launches the emulator through `exec(..., {cwd})`, so its
      // platform command is intentionally just `x-terminal-emulator`; macOS
      // and Windows encode the directory in the command itself.
      assert.ok(command.length > 0);
      assert.equal(cwd, __dirname);
      if (process.platform !== "linux") {
        assert.ok(command.includes(cwd));
      }
    });

    it("does nothing without a project root", () => {
      lumine.project.setPaths([]);
      lumine.commands.dispatch(workspaceElement, "terminal-spawn:root");
      assert.equal(mainModule.spawnCommand.mock.callCount(), 0);
    });
  });

  describe("terminal-spawn:open", () => {
    it("uses the center document instead of a stale tree selection from another project", async () => {
      provideTreeSelection(path.resolve(__dirname, "../../lib"));
      await lumine.workspace.open(__filename);

      lumine.commands.dispatch(workspaceElement, "terminal-spawn:open");

      assert.ok(
        mainModule.spawnCommand.mock.calls.some((call) =>
          isDeepStrictEqual(call.arguments, [`test-terminal "${__dirname}"`, __dirname]),
        ),
      );
    });

    it("spawns the terminal in the active file's directory", async () => {
      const editor = await lumine.workspace.open(__filename);
      const editorElement = lumine.views.getView(editor);
      lumine.commands.dispatch(editorElement, "terminal-spawn:open");

      const cwd = path.dirname(__filename);
      const template = lumine.config.get("terminal-spawn.command");
      const expected = template.replaceAll("{cwd}", cwd).replaceAll("{command}", "");
      assert.ok(
        mainModule.spawnCommand.mock.calls.some((call) =>
          isDeepStrictEqual(call.arguments, [expected, cwd]),
        ),
      );
    });

    it("spawns the terminal at the selection when the tree itself has focus", () => {
      const treeView = document.createElement("div");
      treeView.classList.add("tree-view");
      workspaceElement.appendChild(treeView);
      provideTreeSelection(__filename);

      lumine.commands.dispatch(treeView, "terminal-spawn:open");

      const cwd = path.dirname(__filename);
      const template = lumine.config.get("terminal-spawn.command");
      const expected = template.replaceAll("{cwd}", cwd).replaceAll("{command}", "");
      assert.ok(
        mainModule.spawnCommand.mock.calls.some((call) =>
          isDeepStrictEqual(call.arguments, [expected, cwd]),
        ),
      );
    });

    it("uses the tree selection when the target is inside the tree and outside any row", async () => {
      await lumine.workspace.open(__filename);
      const selectedDirectory = path.resolve(__dirname, "../../lib");
      provideTreeSelection(selectedDirectory);
      const tree = document.createElement("div");
      tree.classList.add("tree-view");
      const background = document.createElement("div");
      tree.appendChild(background);
      workspaceElement.appendChild(tree);

      lumine.commands.dispatch(background, "terminal-spawn:open");

      assert.deepEqual(
        mainModule.spawnCommand.mock.calls.map((call) => call.arguments),
        [[`test-terminal "${selectedDirectory}"`, selectedDirectory]],
      );
    });

    it("opens the terminal for the clicked entry with another entry selected", (t) => {
      const selectedRoot = path.resolve(__dirname, "../../lib");
      lumine.project.setPaths([selectedRoot, __dirname]);
      const target = document.createElement("span");
      workspaceElement.appendChild(target);
      const getEntryForTarget = t.mock.fn((element) =>
        element === target ? { path: __filename, kind: "file" } : null,
      );
      const provider = provideTreeSelection(selectedRoot, getEntryForTarget);

      lumine.commands.dispatch(target, "terminal-spawn:open");
      assert.ok(
        getEntryForTarget.mock.calls.some((call) => isDeepStrictEqual(call.arguments, [target])),
      );
      assert.deepEqual(
        mainModule.spawnCommand.mock.calls.map((call) => call.arguments),
        [[`test-terminal "${__dirname}"`, __dirname]],
      );

      provider.dispose();
      mainModule.spawnCommand.mock.resetCalls();
      lumine.commands.dispatch(target, "terminal-spawn:open");
      assert.deepEqual(
        mainModule.spawnCommand.mock.calls.map((call) => call.arguments),
        [[`test-terminal "${selectedRoot}"`, selectedRoot]],
      );
    });

    it("falls back to the first project root for a clicked synthetic header", () => {
      const firstRoot = path.resolve(__dirname, "../../lib");
      lumine.project.setPaths([firstRoot, __dirname]);
      const target = document.createElement("span");
      workspaceElement.appendChild(target);
      provideTreeSelection(__filename, (element) =>
        element === target ? { path: null, kind: "synthetic-root" } : null,
      );

      lumine.commands.dispatch(target, "terminal-spawn:open");

      assert.deepEqual(
        mainModule.spawnCommand.mock.calls.map((call) => call.arguments),
        [[`test-terminal "${firstRoot}"`, firstRoot]],
      );
    });

    it("falls back to the first project root without a file context", () => {
      lumine.project.setPaths([__dirname]);

      lumine.commands.dispatch(workspaceElement, "terminal-spawn:open");

      const root = lumine.project.getPaths()[0];
      const template = lumine.config.get("terminal-spawn.command");
      const expected = template.replaceAll("{cwd}", root).replaceAll("{command}", "");
      assert.ok(
        mainModule.spawnCommand.mock.calls.some((call) =>
          isDeepStrictEqual(call.arguments, [expected, root]),
        ),
      );
    });
  });

  describe("the context menu", () => {
    it("offers Open System Terminal inside the tree view's shared Terminal submenu", () => {
      const treeView = document.createElement("div");
      treeView.classList.add("tree-view");
      const list = document.createElement("ol");
      list.classList.add("full-menu");
      const entry = document.createElement("li");
      entry.classList.add("file");
      list.appendChild(entry);
      treeView.appendChild(list);
      workspaceElement.appendChild(treeView);
      const terminal = lumine.contextMenu
        .templateForElement(entry)
        .find((item) => item.label === "Terminal");

      assert.equal(
        terminal.submenu.some(
          (item) => item.label === "Open System Terminal" && item.command === "terminal-spawn:open",
        ),
        true,
      );
    });
  });

  describe("the terminal-spawn service", () => {
    it("exposes an open function", () => {
      const service = mainModule.provideTerminalSpawn();
      assert.equal(typeof service.open, "function");
    });

    it("spawns the terminal at the given directory", () => {
      const service = mainModule.provideTerminalSpawn();
      const result = service.open(__dirname);

      const template = lumine.config.get("terminal-spawn.command");
      const expected = template.replaceAll("{cwd}", __dirname).replaceAll("{command}", "");
      assert.ok(
        mainModule.spawnCommand.mock.calls.some((call) =>
          isDeepStrictEqual(call.arguments, [expected, __dirname]),
        ),
      );
      assert.equal(result, undefined);
    });

    it("uses the command template when a command is given", () => {
      const service = mainModule.provideTerminalSpawn();
      service.open(__dirname, "npm test");

      const template = lumine.config.get("terminal-spawn.commandWithArgs");
      const expected = template.replaceAll("{cwd}", __dirname).replaceAll("{command}", "npm test");
      assert.ok(
        mainModule.spawnCommand.mock.calls.some((call) =>
          isDeepStrictEqual(call.arguments, [expected, __dirname]),
        ),
      );
    });

    it("resolves a file path to its parent directory", () => {
      const service = mainModule.provideTerminalSpawn();
      service.open(__filename);

      const cwd = path.dirname(__filename);
      const template = lumine.config.get("terminal-spawn.command");
      const expected = template.replaceAll("{cwd}", cwd).replaceAll("{command}", "");
      assert.ok(
        mainModule.spawnCommand.mock.calls.some((call) =>
          isDeepStrictEqual(call.arguments, [expected, cwd]),
        ),
      );
    });
  });

  describe("the MCP bridge environment", () => {
    const bridgeVariables = ["LUMINE_BRIDGE_HOST", "LUMINE_BRIDGE_PORT", "LUMINE_BRIDGE_TOKEN"];
    let previousEnvironment;

    beforeEach((t) => {
      previousEnvironment = new Map(
        bridgeVariables.map((key) => [
          key,
          Object.prototype.hasOwnProperty.call(process.env, key) ? process.env[key] : undefined,
        ]),
      );
      process.env.LUMINE_BRIDGE_HOST = "stale-host";
      process.env.LUMINE_BRIDGE_PORT = "3999";
      process.env.LUMINE_BRIDGE_TOKEN = "stale-token";
      mainModule.spawnCommand.mock.restore();
      t.mock.method(childProcess, "exec", () => ({ pid: 1234 }));
    });

    afterEach(() => {
      for (const [key, value] of previousEnvironment) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    });

    it("waits for the current bridge port and passes only that bridge variable", async (t) => {
      const { promise, resolve: resolvePort } = Promise.withResolvers();
      const getBridgePortWhenReady = t.mock.fn(() => promise);
      mainModule.consumeMcpBridge({ getBridgePortWhenReady });

      const launch = mainModule.spawnCommand("terminal", __dirname);
      assert.equal(childProcess.exec.mock.callCount(), 0);

      resolvePort(4321);
      await launch;

      const options = childProcess.exec.mock.calls.at(-1).arguments[1];
      assert.equal(options.env.LUMINE_BRIDGE_PORT, "4321");
      assert.equal(options.env.LUMINE_BRIDGE_HOST, undefined);
      assert.equal(options.env.LUMINE_BRIDGE_TOKEN, undefined);
    });

    it("asks the bridge for its current port before every launch", async (t) => {
      const ports = [4321, 4322];
      const getBridgePortWhenReady = t.mock.fn(async () => ports.shift());
      mainModule.consumeMcpBridge({ getBridgePortWhenReady });

      await mainModule.spawnCommand("first", __dirname);
      await mainModule.spawnCommand("second", __dirname);

      assert.equal(getBridgePortWhenReady.mock.callCount(), 2);
      assert.equal(childProcess.exec.mock.calls[0].arguments[1].env.LUMINE_BRIDGE_PORT, "4321");
      assert.equal(childProcess.exec.mock.calls[1].arguments[1].env.LUMINE_BRIDGE_PORT, "4322");
    });

    it("opens normally without bridge variables when the bridge fails", async () => {
      mainModule.consumeMcpBridge({
        getBridgePortWhenReady: () => Promise.reject(new Error("bridge failed")),
      });

      await mainModule.spawnCommand("terminal", __dirname);

      const options = childProcess.exec.mock.calls.at(-1).arguments[1];
      assert.equal(options.env.LUMINE_BRIDGE_HOST, undefined);
      assert.equal(options.env.LUMINE_BRIDGE_PORT, undefined);
      assert.equal(options.env.LUMINE_BRIDGE_TOKEN, undefined);
    });

    it("stops using the bridge after its service is disposed", async () => {
      const disposable = mainModule.consumeMcpBridge({
        getBridgePortWhenReady: () => Promise.resolve(4321),
      });
      disposable.dispose();

      await mainModule.spawnCommand("terminal", __dirname);

      const options = childProcess.exec.mock.calls.at(-1).arguments[1];
      assert.equal(options.env.LUMINE_BRIDGE_PORT, undefined);
    });
  });

  describe("terminal-spawn:list", () => {
    it("shows the preset list and applies the confirmed preset", async () => {
      lumine.commands.dispatch(workspaceElement, "terminal-spawn:list");

      await waitForFrames(() => document.querySelector(".terminal-spawn-list li"), {
        description: "terminal presets",
      });
      const queryEditor = document.querySelector(".terminal-spawn-list lumine-text-editor");
      await lumine.commands.dispatch(queryEditor, "core:confirm");

      const preset = PRESETS.find((p) => p.platform === process.platform);
      assert.equal(lumine.config.get("terminal-spawn.command"), preset.command);
      assert.equal(lumine.config.get("terminal-spawn.commandWithArgs"), preset.commandWithArgs);
    });

    it("applies multiple presets through one kept-open list", async () => {
      await lumine.commands.dispatch(workspaceElement, "terminal-spawn:list");
      const panel = lumine.workspace
        .getModalPanels()
        .find((panel) => panel.getElement().classList.contains("terminal-spawn-list"));
      const list = panel.getElement().querySelector("lumine-input-dialog").getModel();
      await list.runAction("select-list:toggle-keep-open");
      const presets = list.getItems().slice(0, 2);
      assert.equal(presets.length, 2);

      for (const preset of presets) {
        await list.selectItem(preset);
        await list.confirmSelection();
        assert.equal(lumine.config.get("terminal-spawn.command"), preset.command);
        assert.equal(lumine.config.get("terminal-spawn.commandWithArgs"), preset.commandWithArgs);
        assert.equal(panel.isVisible(), true);
      }
    });
  });

  it("makes every Windows Terminal preset inherit the launching environment", () => {
    const windowsTerminalPresets = PRESETS.filter(
      (preset) => preset.platform === "win32" && preset.name.startsWith("Windows Terminal"),
    );
    assert.equal(windowsTerminalPresets.length, 2);
    for (const preset of windowsTerminalPresets) {
      assert.ok(preset.command.includes("new-tab --inheritEnvironment"));
      assert.ok(preset.commandWithArgs.includes("new-tab --inheritEnvironment"));
    }
  });
});
