const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

describe("terminal-spawn commands in editor windows", () => {
  let main;

  beforeEach(async () => {
    globalThis.attachToDOM(lumine.workspace.getElement());
    ({ mainModule: main } = await lumine.packages.activatePackage("terminal-spawn"));
  });
  afterEach(async () => {
    await lumine.packages.deactivatePackage("terminal-spawn");
    await lumine.workspace.discardEditorWindows();
  });
  it("keeps simultaneous queries in independent native hosts", async () => {
    const workspace = lumine.workspace;
    const first = await workspace.open();
    const extra = await workspace.openEditorWindow({ show: false });
    const second = workspace.buildTextEditor();
    extra.getEditorContainer().getActivePane().activateItem(second, { activatePane: true });
    await lumine.commands.dispatch(first.getElement(), "terminal-spawn:list");
    await lumine.commands.dispatch(second.getElement(), "terminal-spawn:list");
    const local = workspace
      .getMainWindow()
      .getElement()
      .querySelector(".terminal-spawn-list lumine-input-dialog")
      .getModel();
    const remote = extra
      .getElement()
      .querySelector(".terminal-spawn-list lumine-input-dialog")
      .getModel();
    assert.equal(remote.getElement().ownerDocument, extra.getDocument());
    await local.setQuery("local");
    await remote.setQuery("remote");
    assert.equal(local.getQuery(), "local");
    assert.equal(remote.getQuery(), "remote");
  });

  it("uses the clicked pane item and the command window's document for untargeted launches", async (t) => {
    const workspace = lumine.workspace;
    await workspace.open(path.resolve(__dirname, "../../README.md"), { opener: "text-editor" });
    const extra = await workspace.openEditorWindow({ show: false });
    const pane = extra.getEditorContainer().getActivePane();
    const clickedItem = await workspace.open(__filename, { pane, opener: "text-editor" });
    const documentPath = path.resolve(__dirname, "../../lib/main.js");
    await workspace.open(documentPath, { pane, opener: "text-editor" });
    const spawn = t.mock.method(main, "spawnCommand", () => {});
    lumine.config.set("terminal-spawn.command", 'test-terminal "{cwd}"');

    const control = extra.getDocument().createElement("div");
    const label = extra.getDocument().createElement("span");
    control.appendChild(label);
    pane.getElement().appendChild(control);
    const registration = workspace.addPaneItemTarget(control, clickedItem);
    try {
      await lumine.commands.dispatch(label, "terminal-spawn:open");
      assert.deepEqual(
        spawn.mock.calls.map((call) => call.arguments),
        [[`test-terminal "${__dirname}"`, __dirname]],
      );

      spawn.mock.resetCalls();
      await lumine.commands.dispatch(pane.getElement(), "terminal-spawn:open");
      const directory = path.dirname(documentPath);
      assert.deepEqual(
        spawn.mock.calls.map((call) => call.arguments),
        [[`test-terminal "${directory}"`, directory]],
      );
    } finally {
      registration.dispose();
      control.remove();
    }
  });
});
