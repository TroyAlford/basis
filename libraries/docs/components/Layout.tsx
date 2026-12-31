import type { DocumentationEntry, PreviewResolver } from 'basis/react'
import { ApplicationBase, Basis, Documentation, Theme } from 'basis/react'
import type { ComponentType, ReactNode } from 'react'
import { isValidElement } from 'react'
import { navigation, pages } from '../routes.ts'
import { anchorHeadings, HEADING_SELECTOR } from '../utilities/headingAnchors'
import { highlight } from './Code.tsx'

/**
 * The docs application shell. It composes the shared {@link Documentation}
 * surface — the same one the static documentation build renders — so the
 * gallery and the published documentation have one presentation.
 */
export class Layout extends ApplicationBase {
  static displayName = 'Layout'

  #observer?: MutationObserver

  protected get routes(): Record<string, { component: ComponentType<unknown> }> {
    return Object.fromEntries(
      pages.map(route => [route.path, { component: route.component }]),
    )
  }

  /**
   * Gallery pages share their opening paragraph with the live preview.
   * @param to - Requested destination.
   * @param signal - Cancellation for the current interaction.
   * @returns A compiled article excerpt or an interactive page introduction.
   */
  protected override resolvePreview(to: string, signal: AbortSignal): ReturnType<PreviewResolver> {
    const article = super.resolvePreview(to, signal)
    if (article || signal.aborted) return article
    const page = pages.find(entry => entry.path === to)
    const component = page?.component
    if (!component || !('introduction' in component) || !isValidElement(component.introduction)) return undefined
    return { content: component.introduction, title: page.title }
  }

  /**
   * The navigation tree, nested by each route's declared parent.
   * @returns The navigation entries.
   */
  protected get navigation(): DocumentationEntry[] {
    return navigation
  }

  override componentDidMount(): void {
    super.componentDidMount()
    const content = document.querySelector<HTMLElement>('.documentation-shell main .content')
    if (!content) return

    const enhance = () => {
      anchorHeadings(content)
      void this.highlightCodeBlocks(content)
    }
    const selector = `${HEADING_SELECTOR}, pre:not(.shiki) > code`
    this.#observer = new MutationObserver(records => {
      for (const record of records) {
        for (const node of Array.from(record.addedNodes)) {
          if (node instanceof Element && (node.matches(selector) || node.querySelector(selector))) {
            enhance()
            return
          }
        }
      }
    })
    this.#observer.observe(content, { childList: true, subtree: true })
    enhance()
  }

  override componentWillUnmount(): void {
    this.#observer?.disconnect()
    super.componentWillUnmount()
  }

  /**
   * Upgrade Markdown fences in the rendered article to Shiki-highlighted code.
   * React page code examples already render through the Code component, so they
   * are skipped here and highlighted by that component instead.
   * @param content - The current documentation content.
   * @returns A promise that settles after every visible fence is processed.
   */
  private async highlightCodeBlocks(content: HTMLElement): Promise<void> {
    const blocks = content.querySelectorAll<HTMLElement>(
      'pre:not(.shiki) > code:not([data-basis-highlighted])',
    )

    for (const code of blocks) {
      const pre = code.parentElement
      if (!pre || pre.closest('.code.component')) continue

      code.dataset.basisHighlighted = 'true'
      const language = code.className.match(/(?:^|\s)language-([\w-]+)/)?.[1] ?? 'text'

      try {
        const html = await highlight(code.textContent ?? '', language)
        if (html && pre.isConnected) this.applyHighlight(pre, code, html)
      } catch {
        /* Leave the readable source in place when the highlighter is unavailable. */
      }
    }
  }

  /**
   * Apply Shiki markup without replacing React-owned host nodes. Replacing the
   * fence with `outerHTML` leaves React's fiber pointing at a detached node,
   * which breaks removal on the next route change.
   * @param pre - The React-owned pre element.
   * @param code - The React-owned code element.
   * @param html - Shiki HTML for the fence.
   */
  private applyHighlight(pre: HTMLElement, code: HTMLElement, html: string): void {
    const template = document.createElement('template')
    template.innerHTML = html

    const shikiPre = template.content.firstElementChild
    const shikiCode = shikiPre?.querySelector('code')
    if (!(shikiPre instanceof HTMLElement) || !(shikiCode instanceof HTMLElement)) return

    for (const attribute of Array.from(shikiPre.attributes)) {
      pre.setAttribute(attribute.name, attribute.value)
    }

    code.innerHTML = shikiCode.innerHTML
  }

  protected layout(content: ReactNode): ReactNode {
    const active = typeof window === 'undefined' ? undefined : window.location.pathname
    return (
      <>
        <Theme />
        <Documentation active={active} icon={<Basis />} navigation={this.navigation} title="Basis Docs">
          {content}
        </Documentation>
      </>
    )
  }

  protected route(outlet: ReactNode): ReactNode {
    return outlet
  }
}
