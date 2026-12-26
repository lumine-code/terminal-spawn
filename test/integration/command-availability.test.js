const { describe, beforeEach, it } = require("node:test");
const assert = require("node:assert/strict");
describe("External terminal command availability", () => {
  beforeEach(async () => {
    globalThis.attachToDOM(lumine.workspace.getElement());
    lumine.project.setPaths([]);
    await lumine.packages.activatePackage("terminal-spawn");
  });
  it("does not resolve real filesystem roots while checking the root command", async (t) => {
    lumine.project.setPaths([__dirname]);
    const editor = await lumine.workspace.open(__filename, { opener: "text-editor" });
    const originalRelativizePath = lumine.project.relativizePath;
    const resolve = t.mock.method(lumine.project, "relativizePath");
    try {
      assert.equal(lumine.commands.canDispatch(editor.getElement(), "terminal-spawn:root"), true);
      assert.equal(resolve.mock.callCount(), 0);
    } finally {
      resolve.mock.mockImplementation(originalRelativizePath);
      editor.destroy();
    }
  });
  it("requires a path or project but leaves terminal presets accessible", () => {
    const target = lumine.workspace.getElement();
    assert.equal(lumine.commands.canDispatch(target, "terminal-spawn:open"), false);
    assert.equal(lumine.commands.canDispatch(target, "terminal-spawn:root"), false);
    assert.equal(lumine.commands.canDispatch(target, "terminal-spawn:list"), true);
    lumine.project.setPaths([__dirname]);
    assert.equal(lumine.commands.canDispatch(target, "terminal-spawn:open"), true);
    assert.equal(lumine.commands.canDispatch(target, "terminal-spawn:root"), true);
  });
});
