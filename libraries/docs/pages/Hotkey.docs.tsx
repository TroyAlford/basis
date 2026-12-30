import { Code } from '../components/Code'
import { DocumentationPage } from '../components/DocumentationPage'

export class HotkeyDocs extends DocumentationPage<Record<string, never>> {
  content() {
    return (
      <>
        <h1>Hotkey</h1>
        <section>
          <p>Place a Hotkey inside the element that should respond. In this toolbar, focus either button and press Mod+Shift+S to save. The binding belongs to the group, so it stays local even when the toolbar moves the group into its overflow menu.</p>
          {Code.format(`
            import { Button, Hotkey, Keyboard, Toolbar } from 'basis/react'

            <Toolbar>
              <Toolbar.Group>
                <Hotkey chord="Mod+Shift+S" description="Save" onKeyPress={this.handleSave} />
                <Button onActivate={this.handleSave}>Save</Button>
                <Button onActivate={this.handleDiscard}>Discard</Button>
              </Toolbar.Group>
            </Toolbar>
            <Hotkey global chord="Mod+P" description="Print" onKeyPress={this.handlePrint} />
          `)}
          <p>Press Mod+P anywhere in the same document to print, even outside the toolbar. The global prop listens on the owning document. A local shortcut only receives key presses that bubble through its parent.</p>
          <p>On a Mac the mounted DOM contains <code>{'<!-- ⌘⇧+s: Save -->'}</code>. Keep the marker in a stable position as with HTMLComment.</p>
          <p>Mod means Command on Apple devices and Control elsewhere. Use Ctrl, Cmd, Alt or Shift for a specific modifier. Names ignore case. Use Plus and Space for those keys, or pass a key from Keyboard.</p>
          <p>Compact prefixes also work. Control accepts ^ or ⌃, Option accepts ~ or ⌥, Command accepts @ or ⌘ and Shift accepts $ or ⇧. For example, ^$P and ⇧⌃P both mean Ctrl+Shift+P.</p>
          {Code.format(`
            <Hotkey chord={Keyboard.Enter} onKeyPress={this.handleConfirm} />
            <Hotkey chord={['Mod+K', 'N']} description="New" onKeyPress={this.handleNew} />
          `)}
          <p>Start a sequence to see the available next keys. Press Escape or leave the scope to cancel. An unrelated key dismisses the hint and keeps its normal behavior. The callback receives the final keydown.</p>
          <p>In an ApplicationBase, press ? to see the shortcuts available at the current focus. Use group to label sections. The guide sorts sections and actions alphabetically. Bare printable keys stay available for typing in editable fields. Bindings in the same scope can share a prefix, but a complete command cannot also be a prefix.</p>
          <p>Use when to leave a matching keypress untouched when the predicate returns false.</p>
          <p>Matching shortcuts prevent the browser default and stop propagation before calling onKeyPress with the native event. A nearer binding takes priority. Hotkey ignores already handled events and composition input. Unmounting removes the listener.</p>
        </section>
      </>
    )
  }
}
