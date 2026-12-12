const { CompositeDisposable, Disposable } = require("lumine");
const childProcess = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const selectPreset = require("./list");

const STRIPPED_ENV_VARS = new Set([
  "NODE_PATH",
  "NODE_ENV",
  "GOOGLE_API_KEY",
  "LUMINE_HOME",
  "LUMINE_BRIDGE_HOST",
  "LUMINE_BRIDGE_PORT",
  "LUMINE_BRIDGE_TOKEN",
]);

function defaultCommand() {
  switch (os.platform()) {
    case "darwin":
      return 'open -a Terminal.app "{cwd}"';
    case "win32":
      return 'start /D "{cwd}" cmd';
    default:
      return "x-terminal-emulator";
  }
}

function defaultCommandWithArgs() {
  switch (os.platform()) {
    case "darwin":
      return `osascript -e 'tell app "Terminal" to do script "cd \\"{cwd}\\" && {command}"'`;
    case "win32":
      return 'start /D "{cwd}" cmd /K "{command}"';
    default:
      return `x-terminal-emulator -e bash -c 'cd "{cwd}"; {command}; exec bash'`;
  }
}

function applyTemplate(template, cwd, command) {
  return template.replace(/\{(cwd|command)\}/g, (_placeholder, name) =>
    name === "cwd" ? cwd : command,
  );
}

function filterProcessEnv() {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!STRIPPED_ENV_VARS.has(key.toUpperCase())) env[key] = value;
  }
  return env;
}

async function bridgePort(bridge, pending) {
  if (typeof bridge?.getBridgePortWhenReady !== "function") return;

  const interrupted = Promise.withResolvers();
  pending.add(interrupted.resolve);
  try {
    const port = await Promise.race([bridge.getBridgePortWhenReady(), interrupted.promise]);
    if (Number.isInteger(port) && port >= 1024 && port <= 65535) return String(port);
  } catch {
    // The bridge is optional. An unavailable bridge must never prevent the
    // user's terminal from opening.
  } finally {
    pending.delete(interrupted.resolve);
  }
}

function retireBridge(owner) {
  // An outgoing provider may never settle its readiness promise. Wake all
  // callers and change the identity even if the same provider later returns.
  for (const wake of owner.pendingPorts) wake();
  owner.pendingPorts = new Set();
}

function connectService(main, owner, connections, service, update) {
  if (owner.retired || main.activation !== owner) return new Disposable();
  const connection = { service };
  connections.add(connection);
  const lease = new Disposable(() => {
    connections.delete(connection);
    owner.subscriptions.remove(lease);
    if (!owner.retired && main.activation === owner) {
      update([...connections].at(-1)?.service ?? null);
    }
  });
  owner.subscriptions.add(lease);
  update(service);
  return lease;
}

function selectedTreePath(selection, context) {
  if (context?.window?.isMain() === false) return;
  return selection?.getSelectionSnapshot?.()?.primary?.path;
}

function fallbackPath(selection, context) {
  if (context?.window?.isMain() === false) return context.documentItem?.getPath?.();
  return selectedTreePath(selection, context) ?? lumine.workspace.getActivePaneItem()?.getPath?.();
}

function getRootDir(activeFilePath) {
  const defaultPath = lumine.project.getPaths()[0];
  if (!activeFilePath) return defaultPath;
  return lumine.project.relativizePath(activeFilePath)[0] ?? defaultPath;
}

function pathForEvent(event, selection) {
  const target = event?.target;
  const entry = selection?.getEntryForTarget?.(target);
  if (entry?.kind === "synthetic-root") return lumine.project.getPaths()[0];
  if (entry) return entry.path;
  const element = target?.nodeType === 1 ? target : target?.parentElement;
  if (element?.closest(".tree-view")) return selectedTreePath(selection, event.context);
  const item = lumine.workspace.getPaneItemForTarget(target);
  if (item) return item.getPath?.();
  const editorPath = lumine.workspace
    .getTextEditorForElement(target, { includeMini: false })
    ?.getPath?.();
  if (editorPath) return editorPath;
  if (event?.context) return event.context.documentItem?.getPath?.();
  return lumine.workspace.getActivePaneItem()?.getPath?.();
}

function resolveDir(filepath) {
  try {
    const real = fs.realpathSync(filepath);
    if (fs.lstatSync(real).isFile()) return path.dirname(filepath);
    return filepath;
  } catch {
    return path.dirname(filepath);
  }
}

module.exports = {
  provideBackgroundTips() {
    return {
      packageName: "terminal-spawn",
      tips: [
        "You can open your system terminal for the current file or folder with {{ 'terminal-spawn:open' | keystroke }}",
      ],
    };
  },

  activate() {
    const owner = {
      bridgeConnections: new Set(),
      pendingPorts: new Set(),
      selectionConnections: new Set(),
      subscriptions: new CompositeDisposable(),
      retired: false,
    };
    const main = this;
    this.activation = owner;
    this.bridgeConnections = owner.bridgeConnections;
    this.mcpBridge = null;
    this.treeViewSelection = null;
    this.disposables = owner.subscriptions;
    this.consumeMcpBridge = function consumeMcpBridge(bridge) {
      return connectService(main, owner, owner.bridgeConnections, bridge, (current) => {
        if (main.mcpBridge === current) return;
        retireBridge(owner);
        main.mcpBridge = current;
      });
    };
    this.consumeTreeViewSelection = function consumeTreeViewSelection(selection) {
      return connectService(main, owner, owner.selectionConnections, selection, (current) => {
        if (main.treeViewSelection === current) return;
        main.treeViewSelection = current;
        lumine.commands.invalidateAvailability();
      });
    };
    owner.subscriptions.add(
      lumine.commands.add("lumine-workspace", {
        "terminal-spawn:open": {
          description: "Spawn an external terminal in this file's folder.",
          isAvailable: (event) =>
            Boolean(pathForEvent(event, this.treeViewSelection) || lumine.project.getPaths()[0]),
          didDispatch: (event) =>
            this.openTerminal(
              pathForEvent(event, this.treeViewSelection),
              undefined,
              event.context,
            ),
        },
        "terminal-spawn:root": {
          description: "Spawn an external terminal at the project root.",
          isAvailable: () => lumine.project.getPaths().length > 0,
          didDispatch: (event) => {
            const selection = this.treeViewSelection;
            const filepath =
              pathForEvent(event, selection) ?? fallbackPath(selection, event.context);
            return this.openTerminal(getRootDir(filepath));
          },
        },
        "terminal-spawn:list": {
          description: "Choose which of the configured terminals to spawn.",
          didDispatch: (event) => selectPreset.show(event.context?.window),
        },
      }),
    );
  },

  deactivate() {
    const owner = this.activation;
    if (!owner) return;
    owner.retired = true;
    retireBridge(owner);
    this.activation = null;
    this.disposables = null;
    this.bridgeConnections = null;
    this.mcpBridge = null;
    this.treeViewSelection = null;
    owner.bridgeConnections.clear();
    owner.selectionConnections.clear();
    try {
      return selectPreset.destroy();
    } finally {
      owner.subscriptions.dispose();
    }
  },

  openTerminal(filepath, command, context) {
    const dirpath = filepath
      ? resolveDir(filepath)
      : getRootDir(fallbackPath(this.treeViewSelection, context));
    if (!dirpath) {
      lumine.notifications.addWarning("terminal-spawn: no directory to open", {
        detail: "Open a project folder or a saved file first.",
      });
      return;
    }
    if (command) {
      const template =
        lumine.config.get("terminal-spawn.commandWithArgs") || defaultCommandWithArgs();
      return module.exports.spawnCommand(applyTemplate(template, dirpath, command), dirpath);
    } else {
      const template = lumine.config.get("terminal-spawn.command") || defaultCommand();
      return module.exports.spawnCommand(applyTemplate(template, dirpath, ""), dirpath);
    }
  },

  async spawnCommand(command, cwd) {
    const owner = this.activation;
    if (!command || !cwd || !owner || owner.retired) return;
    let pending, port;
    do {
      pending = owner.pendingPorts;
      port = await bridgePort(this.mcpBridge, pending);
      if (owner.retired || this.activation !== owner) return;
    } while (pending !== owner.pendingPorts);
    const env = filterProcessEnv();
    if (port) env.LUMINE_BRIDGE_PORT = port;
    try {
      return childProcess.exec(command, { cwd, env });
    } catch (error) {
      if (error.code === "EACCES") {
        lumine.notifications.addError("Permission denied to run the terminal command", {
          detail: `Directory: ${cwd}\nCommand: ${command}\n\n${error.message}`,
          dismissable: true,
        });
      } else {
        throw error;
      }
    }
  },

  consumeMcpBridge(_bridge) {
    return new Disposable();
  },

  consumeTreeViewSelection(_selection) {
    return new Disposable();
  },

  provideTerminalSpawn() {
    const owner = this.activation;
    return {
      open: (dirpath, command) => {
        if (owner && this.activation === owner && !owner.retired) {
          return this.openTerminal(dirpath, command);
        }
      },
    };
  },
};
