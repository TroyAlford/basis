import type { Content } from '../components/Component/Component'
import type { Mixin } from '../types/Mixin'
import { observeResize } from '../utilities/resizeObserver'

/** A container's width classification, independent of the viewport. */
export enum Breakpoint {
  Mobile = 'mobile',
  Narrow = 'narrow',
  Wide = 'wide',
}

/** Inclusive upper width limits for the mobile and narrow breakpoints, in CSS pixels. */
export interface ResponsiveBreakpoints {
  /** Largest mobile width. */
  mobile: number,
  /** Largest narrow width. */
  narrow: number,
}

/** The default mobile limit and the 8.5-inch (816 CSS pixel) article width. */
export const DEFAULT_BREAKPOINTS: Readonly<ResponsiveBreakpoints> = {
  mobile: 575,
  narrow: 816,
}

/** Context contributed by the Responsive mixin to a component's render prop. */
export interface ResponsiveContent {
  /** Current container breakpoint. Before mount, this is Wide. */
  breakpoint: Breakpoint,
}

/** The measured container size delivered to the optional resize callback. */
export interface ResponsiveSize extends ResponsiveContent {
  /** Container border-box height in CSS pixels. */
  height: number,
  /** Container border-box width in CSS pixels. */
  width: number,
}

/** Props understood by the Responsive mixin. */
export interface IResponsive<Context extends ResponsiveContent = ResponsiveContent> {
  /** Override either inclusive upper width limit. */
  breakpoints?: Partial<ResponsiveBreakpoints>,
  /** Static JSX (CSS-only) or a render prop (rerenders when the breakpoint changes). */
  children?: Content<Context>,
  /** Receive the initial size and subsequent dimension or breakpoint changes. */
  onResize?: (size: ResponsiveSize) => void,
}

/** The small host surface the lifecycle needs. */
interface Host {
  forceUpdate(): void,
  props: IResponsive,
  rootNode: HTMLElement | SVGElement | null,
}

interface Binding {
  element: HTMLElement | SVGElement,
  frame?: number,
  size?: ResponsiveSize,
  unsubscribe: () => void,
}

const bindings = new WeakMap<Host, Binding>()

/**
 * Classify a width using the component's current limits.
 * @param width - Container border-box width.
 * @param overrides - Optional custom inclusive limits.
 * @returns The resolved breakpoint.
 */
function classify(width: number, overrides: Partial<ResponsiveBreakpoints> = {}): Breakpoint {
  const mobile = overrides.mobile ?? DEFAULT_BREAKPOINTS.mobile
  const narrow = overrides.narrow ?? DEFAULT_BREAKPOINTS.narrow
  if (!Number.isFinite(mobile) || !Number.isFinite(narrow) || mobile < 0 || narrow <= mobile) {
    throw new RangeError('Responsive breakpoints require 0 <= mobile < narrow')
  }
  if (width <= mobile) return Breakpoint.Mobile
  if (width <= narrow) return Breakpoint.Narrow
  return Breakpoint.Wide
}

/**
 * Measure once, publish the DOM attribute, and notify only the interested consumers.
 * @param host - Mounted component.
 * @param binding - Active root subscription.
 */
function measure(host: Host, binding: Binding): void {
  if (bindings.get(host) !== binding) return
  const { element, size: previous } = binding
  // HTML layout dimensions include padding and borders, but not transforms.
  const { height, width } = element instanceof HTMLElement
    ? { height: element.offsetHeight, width: element.offsetWidth }
    : element.getBoundingClientRect()
  const breakpoint = classify(width, host.props.breakpoints)
  const size = { breakpoint, height, width }
  binding.size = size

  if (element.getAttribute('data-breakpoint') !== breakpoint) {
    element.setAttribute('data-breakpoint', breakpoint)
  }
  const changed = (previous?.breakpoint ?? Breakpoint.Wide) !== breakpoint
  if (changed && typeof host.props.children === 'function') host.forceUpdate()
  if (!previous || changed || previous.height !== height || previous.width !== width) {
    host.props.onResize?.(size)
  }
}

/**
 * Release a root's observation and its owned attribute.
 * @param host - Component whose root is no longer observed.
 */
function unbind(host: Host): void {
  const binding = bindings.get(host)
  if (!binding) return
  bindings.delete(host)
  if (binding.frame !== undefined) cancelAnimationFrame(binding.frame)
  binding.unsubscribe()
  if (binding.element.getAttribute('data-breakpoint') === binding.size?.breakpoint) {
    binding.element.removeAttribute('data-breakpoint')
  }
}

/**
 * Attach to the mounted root, including after a root replacement.
 * @param host - Component to observe.
 * @param remeasure - Whether its configured width thresholds changed.
 */
function bind(host: Host, remeasure = false): void {
  const element = host.rootNode
  const previous = bindings.get(host)
  if (previous && previous.element === element) {
    if (remeasure) measure(host, previous)
    return
  }
  unbind(host)
  if (!element) return

  const binding: Binding = {
    element,
    size: previous?.size,
    unsubscribe: observeResize(element, () => {
      /*
       * The breakpoint may change the height of its own observed root.
       * Publish in the next frame, outside native ResizeObserver delivery.
       */
      if (binding.frame !== undefined) return
      binding.frame = requestAnimationFrame(() => {
        binding.frame = undefined
        measure(host, binding)
      })
    }),
  }
  bindings.set(host, binding)
  measure(host, binding)
}

/**
 * Observe the component's root with the shared ResizeObserver and maintain
 * its data-breakpoint attribute. Static children never rerender for a resize;
 * functional children receive the composed context and rerender only across
 * breakpoint boundaries.
 */
export const Responsive: Mixin<IResponsive> = {
  componentDidMount(component): void {
    bind(component)
  },
  componentDidUpdate(component, previous): void {
    const { breakpoints } = component.props
    bind(
      component,
      previous.breakpoints?.mobile !== breakpoints?.mobile || previous.breakpoints?.narrow !== breakpoints?.narrow,
    )
  },
  componentWillUnmount(component): void {
    unbind(component)
  },
  contentContext(component) {
    return { breakpoint: bindings.get(component)?.size?.breakpoint ?? Breakpoint.Wide }
  },
  defaultProps: {},
}
