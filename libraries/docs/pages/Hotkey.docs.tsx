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
            import { Hotkey, Keys } from 'basis/react'

            <Hotkey controlOrCommand shift chord={Keys.S} description="Save" onKeyPress={this.handleSave} />
          `)}
          <p>The mounted DOM contains <code>{'<!-- ⌘⇧+s: Save -->'}</code>. Keep the marker in a stable position as with HTMLComment.</p>
          <p>Keys is an alias for Keyboard. Pass a single key or an ordered sequence. Letters match regardless of case. Set alt, command, control or shift on the first step, or use ⌥, ⌘, ⌃ and ⇧ on individual steps. Use controlOrCommand for either Control or Command.</p>
          {Code.format(`
            <Hotkey chord="⌘P" onKeyPress={this.handlePrint} />
            <Hotkey chord={['⇧⌃P', 'N']} description="New" onKeyPress={this.handleNew} />
          `)}
          <p>For a sequence, press each step within one second of the last. An unrelated key or leaving the scope cancels the sequence. The callback receives the final keydown.</p>
          <p>Matching shortcuts prevent the browser default and stop propagation before calling onKeyPress with the native event. A nearer binding takes priority. Hotkey ignores already handled events and composition input. Unmounting removes the listener.</p>
        </section>
      </>
    )
  }
}
