import * as React from 'react'
import { createPortal } from 'react-dom'
import type { Mixin } from '../types/Mixin'
import { observeResize } from '../utilities/resizeObserver'
import { OverflowMenu } from './OverflowMenu'

import './Overflow.styles.ts'

/** How overflow is handled. */
export enum OverflowMode {
  /** Move overflowing items into a dynamic `…` flyout on the right. */
  Truncate = 'truncate',
  /** Wrap overflowing items onto additional lines. */
  Wrap = 'wrap',
}

/** Props provided by the Overflow mixin. */
export interface IOverflow {
  /** How items that do not fit are handled. Defaults to truncating into a flyout. */
  overflow?: OverflowMode,
  /** Accessible label for the overflow trigger button. */
  overflowAriaLabel?: string,
  /** Content displayed on the overflow trigger button. */
  overflowLabel?: React.ReactNode,
  /** Shorthand for `overflow="wrap"`. */
  wrap?: boolean,
}

/** State owned by the Overflow mixin. */
export interface OverflowState {
  hidden: number[],
  revision: number,
}

/** Component state shape for the Overflow mixin. */
export interface IOverflowState {
  overflow: OverflowState,
}

interface OverflowItem {
  divider: boolean,
  key: string,
  node: React.ReactElement,
}

interface OverflowCache {
  hadStaleItems: boolean,
  renderedIndices: Set<number>,
  renderedItems: OverflowItem[],
  targets?: Map<string, { attach: React.RefCallback<HTMLSpanElement>, node: HTMLElement }>,
  unsubscribe?: () => void,
  widths: Map<number, { node: React.ReactElement, width: number }>,
}

interface OverflowHost {
  isOverflowSeparator?(node: React.ReactElement): boolean,
  props: IOverflow,
  rootNode: HTMLElement | SVGElement | null,
  setState: (
    state: Partial<IOverflowState> | ((current: IOverflowState) => Partial<IOverflowState>),
  ) => unknown,
  state: Partial<IOverflowState>,
}

const caches = new WeakMap<object, OverflowCache>()

/**
 * Get or create the per-instance cache for an Overflow component.
 * @param component - The component instance.
 * @returns The instance cache.
 */
function cacheFor(component: object): OverflowCache {
  const existing = caches.get(component)
  if (existing) return existing
  const cache: OverflowCache = {
    hadStaleItems: false,
    renderedIndices: new Set<number>(),
    renderedItems: [],
    widths: new Map<number, { node: React.ReactElement, width: number }>(),
  }
  caches.set(component, cache)
  return cache
}

/**
 * Treat a mixin hook's component argument as an Overflow host.
 * @param component - The component instance.
 * @returns The Overflow host view.
 */
function hostOf(component: unknown): OverflowHost {
  return component as OverflowHost
}

/**
 * Read the Overflow state from a host, tolerating a component that replaced
 * default state without spreading the mixin defaults.
 * @param host - The Overflow host.
 * @returns The Overflow state.
 */
function overflowStateOf(host: OverflowHost): OverflowState {
  return host.state.overflow ?? { hidden: [], revision: 0 }
}

/**
 * Determine whether the host is in wrap mode.
 * @param props - The host props.
 * @returns Whether overflow should wrap.
 */
function isWrapping(props: IOverflow): boolean {
  return Boolean(props.wrap) || props.overflow === OverflowMode.Wrap
}

/**
 * Flatten children into the top-level constructs the row moves as a unit.
 * Fragments are transparent so a mapped list of Buttons participates in
 * overflow individually, while a group component stays together.
 * @param children - The root children.
 * @param isSeparator - Whether a child is a separator.
 * @param prefix - Key prefix for recursively flattened arrays/fragments.
 * @returns The flattened items.
 */
function collectItems(
  children: React.ReactNode,
  isSeparator: (node: React.ReactElement) => boolean,
  prefix = '',
): OverflowItem[] {
  const result: OverflowItem[] = []

  const visit = (input: React.ReactNode, currentPrefix: string): void => {
    if (input === null || input === undefined || typeof input === 'boolean') return
    if (Array.isArray(input)) {
      input.forEach((child, index) => visit(child, `${currentPrefix}${index}-`))
      return
    }
    if (!React.isValidElement(input)) return
    if (input.type === React.Fragment) {
      const fragment = input.props as { children?: React.ReactNode }
      visit(fragment.children, `${currentPrefix}fragment-${String(input.key ?? result.length)}-`)
      return
    }
    const node = input as React.ReactElement<{ children?: React.ReactNode }>
    result.push({
      divider: isSeparator(node),
      key: `${currentPrefix}${String(node.key ?? result.length)}`,
      node,
    })
  }

  visit(children, prefix)
  return result
}

/**
 * Parse a CSS pixel length from a computed style value.
 * @param value - The computed style value.
 * @returns The pixel value, or undefined when it is not a pixel length.
 */
function parsePixels(value: string | undefined): number | undefined {
  if (!value) return undefined
  const parsed = Number.parseFloat(value)
  return Number.isFinite(parsed) ? parsed : undefined
}

/**
 * Trim separators that would touch the top or bottom of the overflow flyout
 * and collapse adjacent separators left behind by removed constructs.
 * @param items - Overflow entries paired with their original indices.
 * @returns The entries that should render in the flyout.
 */
function trimOverflowItems(
  items: { index: number, item: OverflowItem }[],
): { index: number, item: OverflowItem }[] {
  let start = 0
  let end = items.length
  while (start < end && items[start].item.divider) start++
  while (end > start && items[end - 1].item.divider) end--

  const result: { index: number, item: OverflowItem }[] = []
  for (let i = start; i < end; i++) {
    const entry = items[i]
    if (entry.item.divider && result[result.length - 1]?.item.divider) continue
    result.push(entry)
  }
  return result
}

/**
 * Measure the current row and move items that do not fit into the overflow
 * flyout. Widths are cached per index and refreshed whenever the corresponding
 * child element identity changes.
 * @param component - The component instance.
 */
function measure(component: unknown): void {
  const host = hostOf(component)
  const root = host.rootNode as HTMLElement | null
  if (!root) return

  const cache = cacheFor(host)
  const current = overflowStateOf(host)

  if (isWrapping(host.props)) {
    if (current.hidden.length > 0) {
      host.setState(prev => ({
        overflow: {
          hidden: [],
          revision: ((prev as Partial<IOverflowState>).overflow?.revision ?? 0) + 1,
        },
      }))
    }
    return
  }

  const containerWidth = root.getBoundingClientRect().width || root.clientWidth
  if (containerWidth <= 0) return

  const items = cache.renderedItems
  const wrappers = new Map<number, HTMLElement>()
  const track = Array.from(root.children).find(child => child.classList.contains('track'))
  if (track) {
    for (const child of Array.from(track.children)) {
      const element = child as HTMLElement
      if (!element.classList.contains('item')) continue
      const index = Number(element.dataset.index)
      if (Number.isFinite(index)) wrappers.set(index, element)
    }
  }

  for (let index = 0; index < items.length; index++) {
    const wrapper = wrappers.get(index)
    if (!wrapper) continue
    const width = wrapper.getBoundingClientRect().width || wrapper.offsetWidth
    if (width <= 0 && cache.widths.has(index)) continue
    cache.widths.set(index, { node: items[index].node, width })
  }

  const rootStyle = typeof getComputedStyle === 'function' ? getComputedStyle(root) : undefined
  const fontSize = parsePixels(rootStyle?.fontSize) ?? 16
  const rootGap = parsePixels(rootStyle?.columnGap) ?? fontSize * 0.25
  const trackStyle = rootStyle && typeof getComputedStyle === 'function'
    ? getComputedStyle((track as HTMLElement | undefined) ?? root)
    : undefined
  const itemGap = parsePixels(trackStyle?.columnGap) ?? rootGap

  const overflow = Array.from(root.children).find(child => child.classList.contains('overflow'))
  const trigger = overflow
    ? Array.from(overflow.children).find(child => child.tagName === 'BUTTON') as HTMLElement | undefined
    : undefined
  const measuredTrigger = trigger?.getBoundingClientRect().width || trigger?.offsetWidth
  /*
   * The trigger is styled at a fixed 2em width; use the same reservation
   * before the trigger mounts so appearing/disappearing never oscillates.
   */
  const triggerWidth = measuredTrigger && measuredTrigger > 0 ? measuredTrigger : fontSize * 2

  const widths = items.map((_, index) => cache.widths.get(index)?.width ?? 0)
  const gapWidth = Math.max(0, items.length - 1) * itemGap
  const total = widths.reduce((sum, width) => sum + width, 0) + gapWidth

  let hidden: number[] = []
  if (total > containerWidth && items.length > 0) {
    let used = 0
    let visibleCount = 0
    for (let index = 0; index < items.length; index++) {
      const next = used + widths[index] + (index > 0 ? itemGap : 0)
      const withTrigger = next + rootGap + triggerWidth
      if (withTrigger > containerWidth) break
      used = next
      visibleCount++
    }
    while (visibleCount > 0 && items[visibleCount - 1].divider) visibleCount--
    if (visibleCount < items.length) {
      hidden = Array.from({ length: items.length - visibleCount }, (_, offset) => visibleCount + offset)
    }
  }

  const unchanged = current.hidden.length === hidden.length
    && current.hidden.every((value, index) => value === hidden[index])
  if (!unchanged || cache.hadStaleItems) {
    host.setState(prev => ({
      overflow: {
        hidden,
        revision: ((prev as Partial<IOverflowState>).overflow?.revision ?? 0) + 1,
      },
    }))
  }
}

/** Mixin for rows that truncate overflow into a dynamic flyout or wrap it. */
export const Overflow: Mixin<IOverflow> = {
  attributes(props) {
    return {
      'data-overflow': isWrapping(props) ? OverflowMode.Wrap : OverflowMode.Truncate,
    }
  },

  componentDidMount(component): void {
    const host = hostOf(component)
    const cache = cacheFor(host)
    if (host.rootNode) {
      cache.unsubscribe = observeResize(host.rootNode, () => measure(host))
    }
    // Hydration must first reuse the server's inline children.
    cache.targets = new Map()
    host.setState(prev => ({
      overflow: { ...overflowStateOf(host), revision: (prev.overflow?.revision ?? 0) + 1 },
    }))
  },

  componentDidUpdate(component): void {
    measure(hostOf(component))
  },

  componentWillUnmount(component): void {
    const host = hostOf(component)
    const cache = caches.get(host)
    cache?.unsubscribe?.()
    caches.delete(host)
  },

  defaultProps: {
    overflow: OverflowMode.Truncate,
    overflowAriaLabel: 'More actions',
    overflowLabel: '…',
    wrap: false,
  },

  defaultState: {
    overflow: { hidden: [], revision: 0 },
  },

  render<T extends React.ReactElement>(element: T, component): T {
    const host = hostOf(component)
    const cache = cacheFor(host)
    const props = host.props
    const children = (element.props as { children?: React.ReactNode }).children
    const items = collectItems(children, node => Boolean(host.isOverflowSeparator?.(node)))

    cache.renderedItems = items
    cache.renderedIndices = new Set<number>()
    cache.hadStaleItems = false

    const state = overflowStateOf(host)
    const hiddenSet = new Set<number>(isWrapping(props) ? [] : state.hidden)
    const visible: { index: number, item: OverflowItem }[] = []

    items.forEach((item, index) => {
      const cached = cache.widths.get(index)
      const stale = !cached || cached.node !== item.node
      if (stale) cache.hadStaleItems = true
      if (hiddenSet.has(index) && !stale) return
      visible.push({ index, item })
      cache.renderedIndices.add(index)
    })

    const overflowEntries = trimOverflowItems(items
      .map((item, index) => ({ index, item }))
      .filter(({ index }) => hiddenSet.has(index) && !cache.renderedIndices.has(index)))

    // The portal container stays stable while a slot moves between the row and flyout.
    const portals: React.ReactPortal[] = []
    const keys = new Set(items.map(item => item.key))
    const targets = cache.targets
    if (targets) {
      for (const key of targets.keys()) {
        if (!keys.has(key)) targets.delete(key)
      }
      for (const item of items) {
        let target = targets.get(item.key)
        if (!target) {
          const node = document.createElement('div')
          node.className = 'item'
          target = {
            attach: marker => {
              if (!marker) return undefined
              marker.before(node)
              return () => { node.remove() }
            },
            node,
          }
          targets.set(item.key, target)
        }
        portals.push(createPortal(item.node, target.node, item.key))
      }
    }

    const slot = ({ index, item }: { index: number, item: OverflowItem }) => {
      const target = targets?.get(item.key)
      if (!target) return <div key={item.key} className="item" data-index={index}>{item.node}</div>
      target.node.dataset.index = String(index)
      return <span key={item.key} ref={target.attach} hidden />
    }
    const track = <div className="track">{visible.map(slot)}</div>

    let overflow: React.ReactElement | null = null
    if (overflowEntries.length > 0) {
      overflow = (
        <OverflowMenu
          ariaLabel={props.overflowAriaLabel}
          className="overflow"
          label={props.overflowLabel}
        >
          {overflowEntries.map(slot)}
        </OverflowMenu>
      )
    }

    return React.cloneElement(element, {}, track, overflow, portals) as T
  },
}
