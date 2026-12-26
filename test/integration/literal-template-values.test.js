const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const childProcess = require("node:child_process");
const { Disposable } = require("lumine");

describe("terminal-spawn literal template values", () => {
  let scratch, temporaryRoot, service, lease, previousPaths, editor;

  beforeEach(async (t) => {
    for (const method of ["openExternal", "openPath", "showItemInFolder", "openApplication"]) {
      t.mock.method(lumine.shell, method, async () => {});
    }
    t.mock.method(lumine.application, "openWindow", async () => {});
    t.mock.method(childProcess, "exec", () => ({}));
    temporaryRoot = fs.realpathSync.native(os.tmpdir());
    scratch = fs.realpathSync.native(
      fs.mkdtempSync(path.join(temporaryRoot, "terminal-template-")),
    );
    previousPaths = lumine.project.getPaths();
    lease = lumine.packages.serviceHub.consume("terminal-spawn", "^1.0.0", (provided) => {
      service = provided;
      return new Disposable(() => {
        service = null;
      });
    });
    await lumine.packages.activatePackage("terminal-spawn");
    assert.notEqual(service, undefined);
    lumine.config.set("terminal-spawn.command", 'launch "{cwd}"');
    lumine.config.set("terminal-spawn.commandWithArgs", 'launch "{cwd}" --request "{command}"');
  });

  afterEach(async () => {
    editor?.destroy();
    editor = null;
    lease?.dispose();
    await lumine.project.setPaths(previousPaths);
    if (lumine.packages.isPackageLoaded("terminal-spawn")) {
      await lumine.packages.deactivatePackage("terminal-spawn");
    }
    const target = fs.realpathSync.native(scratch);
    const relative = path.relative(fs.realpathSync.native(temporaryRoot), target);
    if (
      !relative ||
      relative === ".." ||
      relative.startsWith(".." + path.sep) ||
      path.isAbsolute(relative)
    ) {
      throw new Error("Refusing cleanup outside the owned temporary child");
    }
    fs.rmSync(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 25 });
  });

  async function capturedLaunch() {
    await conditionPromise(() => childProcess.exec.mock.callCount() === 1);
    return childProcess.exec.mock.calls.at(-1).arguments;
  }

  it("preserves dollar replacement syntax and placeholder text in an existing directory", async () => {
    const directory = path.join(scratch, "literal $& {command}");
    fs.mkdirSync(directory);
    service.open(directory, "echo ready");
    const [command, options] = await capturedLaunch();
    assert.equal(command, `launch "${directory}" --request "echo ready"`);
    assert.equal(options.cwd, directory);
  });

  it("preserves replacement syntax and placeholder text in the supplied command", async () => {
    const requested = "echo $& {cwd} $$";
    service.open(scratch, requested);
    const [command, options] = await capturedLaunch();
    assert.equal(command, `launch "${scratch}" --request "${requested}"`);
    assert.equal(options.cwd, scratch);
  });

  it("retains ordinary command dispatch and resolves an owned file to its directory", async () => {
    const file = path.join(scratch, "ordinary.txt");
    fs.writeFileSync(file, "control\n");
    editor = await lumine.workspace.open(file);
    const workspace = lumine.views.getView(lumine.workspace);
    globalThis.attachToDOM(workspace);
    lumine.commands.dispatch(lumine.views.getView(editor), "terminal-spawn:open");
    const [command, options] = await capturedLaunch();
    assert.equal(command, `launch "${scratch}"`);
    assert.equal(options.cwd, scratch);
  });
});
