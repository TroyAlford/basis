import { Code } from '../components/Code'
import { DocumentationPage } from '../components/DocumentationPage'

export class HotkeyDocs extends DocumentationPage<Record<string, never>> {
  content() {
    return (
      <>
        <h1>Hotkey</h1>
        <section>
          <p>Place a Hotkey inside the element that should receive the shortcut. It listens for keydown events that bubble to that element. Use global to listen on the owning document.</p>
          {Code.format(`
            import { Hotkey } from 'basis/react'

            <Hotkey chord="Mod+Shift+S" description="Save" onKeyPress={this.handleSave} />
          `)}
          <p>On a Mac the mounted DOM contains <code>{'<!-- ⌘⇧+s: Save -->'}</code>. Keep the marker in a stable position as with HTMLComment.</p>
          <p>Mod means Command on Apple devices and Control elsewhere. Use Ctrl, Cmd, Alt or Shift for a specific modifier. Names ignore case. Use Plus and Space for those keys, or pass a key from Keys.</p>
          <p>Compact prefixes also work. Control accepts ^ or ⌃, Option accepts ~ or ⌥, Command accepts @ or ⌘ and Shift accepts $ or ⇧. For example, ^$P and ⇧⌃P both mean Ctrl+Shift+P.</p>
          {Code.format(`
            <Hotkey chord="Mod+P" onKeyPress={this.handlePrint} />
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
