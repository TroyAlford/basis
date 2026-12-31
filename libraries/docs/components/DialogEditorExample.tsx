import { Editor, Help, TextEditor } from 'basis/react'

interface Value {
  name: string,
  notes: string,
  slug: string,
}

export class DialogEditorExample extends Editor<Value, HTMLDivElement> {
  static displayName = 'DialogEditorExample'

  static initialize(initialValue: Partial<Value>): Value {
    return {
      name: initialValue.name ?? '',
      notes: initialValue.notes ?? '',
      slug: initialValue.slug ?? '',
    }
  }

  override get tag() {
    return 'div' as const
  }

  override content() {
    return super.content(
      <div style={{ display: 'grid', gap: '1rem' }}>
        <div>
          <strong>Name</strong>
          <TextEditor
            autoFocus
            selectOnFocus
            field="name"
            placeholder="Name"
            value={this.current.name}
            onChange={this.handleField}
          />
        </div>
        <div>
          <strong>Slug</strong> <Help to="/utilities#string-and-naming" />
          <TextEditor
            field="slug"
            placeholder="slug"
            value={this.current.slug}
            onChange={this.handleField}
          />
        </div>
        <div>
          <strong>Notes</strong> <Help to="/components/text-editor" />
          <TextEditor
            multiline
            field="notes"
            placeholder="Optional notes"
            value={this.current.notes}
            onChange={this.handleField}
          />
        </div>
      </div>,
    )
  }
}
