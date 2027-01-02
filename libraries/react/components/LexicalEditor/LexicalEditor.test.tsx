import { render, waitFor } from 'basis/testing'
import { describe, expect, mock, test } from 'bun:test'
import { $getRoot, getNearestEditorFromDOMNode } from 'lexical'
import { LexicalEditor } from './LexicalEditor'

describe('LexicalEditor', () => {
  test('loads a controlled document without emitting changes and follows replacement values', async () => {
    const onChange = mock()
    const mounted = await render(<LexicalEditor value="<p>First</p>" onChange={onChange} />)
    try {
      await waitFor(() => mounted.node.querySelector('[contenteditable="true"]')?.textContent === 'First')
      expect(onChange).not.toHaveBeenCalled()
      await mounted.update(<LexicalEditor value="<p>Second</p>" onChange={onChange} />)
      await waitFor(() => mounted.node.querySelector('[contenteditable="true"]')?.textContent === 'Second')
      expect(onChange).not.toHaveBeenCalled()
    } finally {
      mounted.unmount()
    }
  })

  test('keeps a read-only document non-editable and hides the toolbar', async () => {
    const mounted = await render(<LexicalEditor readOnly value="<p>Document</p>" />)
    try {
      await waitFor(() => mounted.node.querySelector('[contenteditable="false"]')?.textContent === 'Document')
      expect(mounted.node.querySelector('.toolbar')).toBeNull()
      expect(mounted.node.querySelector('.view-selector')).toBeNull()
    } finally {
      mounted.unmount()
    }
  })

  test('emits markup for content edits and ignores caret movement', async () => {
    const onChange = mock()
    const mounted = await render(<LexicalEditor initialValue="<p>Hello</p>" onChange={onChange} />)
    try {
      const surface = await waitFor(() => mounted.node.querySelector('[contenteditable="true"]'))
      const editor = getNearestEditorFromDOMNode(surface)
      if (!editor) throw new Error('Missing Lexical editor')
      editor.update(() => {
        $getRoot().selectEnd()
      }, { discrete: true })
      expect(onChange).not.toHaveBeenCalled()
      editor.update(() => {
        $getRoot().getAllTextNodes()[0]?.setTextContent('Changed')
      }, { discrete: true })
      await waitFor(() => onChange.mock.calls.length > 0)
      expect(onChange.mock.calls[0]?.[0]).toBe('<p>Changed</p>')
    } finally {
      mounted.unmount()
    }
  })
})
