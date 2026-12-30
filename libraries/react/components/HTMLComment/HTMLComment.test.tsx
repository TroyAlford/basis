import { describe, expect, test } from 'bun:test'
import * as React from 'react'
import { renderToString } from 'react-dom/server'
import { render } from '../../testing/render'
import { waitFor } from '../../testing/waitFor'
import { HTMLComment } from './HTMLComment'

describe('HTMLComment', () => {
  test('server rendering leaves an empty hidden span for hydration', () => {
    const html = renderToString(<HTMLComment>marker</HTMLComment>)
    expect(html).toContain('<span')
    expect(html).toContain('hidden')
    expect(html).not.toContain('marker')
  })

  test('updates the native comment in place and releases both nodes on unmount', async () => {
    const ref = React.createRef<HTMLSpanElement>()
    const app = await render(<HTMLComment nodeRef={ref}>first</HTMLComment>)
    const span = ref.current
    const comment = app.root.firstChild
    expect(span?.tagName).toBe('SPAN')
    expect(span?.parentNode).toBeNull()
    expect(comment?.nodeType).toBe(Node.COMMENT_NODE)
    expect(app.root.innerHTML).toBe('<!-- first -->')

    await app.update(<HTMLComment nodeRef={ref}>second</HTMLComment>)
    expect(app.root.firstChild).toBe(comment)
    expect(app.root.innerHTML).toBe('<!-- second -->')

    app.unmount()
    await waitFor(() => ref.current === null)
    expect(app.root.childNodes).toHaveLength(0)
    expect(comment?.parentNode).toBeNull()
    expect(span?.parentNode).toBeNull()
  })

  test('replaces a mounted marker at the same position with an element and back', async () => {
    const app = await render(<div><HTMLComment>first</HTMLComment><b>next</b></div>)
    const marker = app.node.firstChild
    await app.update(<div><span>replacement</span><b>next</b></div>)
    expect(app.node.innerHTML).toBe('<span>replacement</span><b>next</b>')
    expect(marker?.parentNode).toBeNull()
    await app.update(<div><HTMLComment>second</HTMLComment><b>next</b></div>)
    expect(app.node.innerHTML).toBe('<!-- second --><b>next</b>')
    app.unmount()
  })

  test('removes only the marker between surviving siblings and can mount it again', async () => {
    const app = await render(<div>before<HTMLComment />after</div>)
    expect(app.node.innerHTML).toBe('before<!---->after')
    const marker = app.node.childNodes[1]
    await app.update(<div>before{null}after</div>)
    expect(app.node.innerHTML).toBe('beforeafter')
    expect(marker.parentNode).toBeNull()
    await app.update(<div>before<HTMLComment />after</div>)
    expect(app.node.innerHTML).toBe('before<!---->after')
    expect(app.node.childNodes[1]).not.toBe(marker)
    app.unmount()
  })
})
