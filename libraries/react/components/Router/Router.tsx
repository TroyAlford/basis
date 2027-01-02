import * as React from 'react'
import { parseTemplateURI } from '../../../utilities/functions/parseTemplateURI'
import { NavigateEvent } from '../../events/NavigateEvent'
import { ensureNavigateRequestListener, registerNavigateHandler } from '../../events/NavigateRequestEvent'
import { Component } from '../Component/Component'
import { Dialog } from '../OverlayProvider/Dialog'
import type { LinkPreview } from '../Preview/Preview'
import { PreviewContext } from '../Preview/Preview'
import { Link } from './Link'
import { Location } from './Location'
import { Redirect } from './Redirect'
import { Route } from './Route'
import { Switch } from './Switch'

/** Props for the Router component */
interface Props {
  /** The routes to render */
  children: React.ReactNode,
  /** The URL to use for server-side rendering (pathname + search) */
  url?: string,
}

const WILDCARD_ROUTES = ['*', '.*']

/** Session history state key recording this Router's position in the browser history stack. */
const HISTORY_BASIS_INDEX = 'basisIndex'

/**
 * If `history.go` does not emit `popstate`, clear {@link Router.#popstateIgnoreOne} so later events
 * are not swallowed.
 */
const POPSTATE_IGNORE_FALLBACK_MS = 250

interface Editable {
  readonly dirty: boolean,
}

interface NavigablePage {
  onBeforeNavigate?: (url: string) => boolean | Promise<boolean>,
}

interface CompiledExcerpt {
  /** Render relative fragments against the registered route. */
  content: (destination: string) => React.ReactNode,
  /** Article or section heading. */
  title: string,
}

type RouteComponent = Editable | NavigablePage

const isRouteComponent = (value: unknown): value is RouteComponent => (
  !!value && typeof value === 'object'
)

/**
 * A component for client-side routing between pages
 * @example
 * <Router>
 *   <Router.Switch>
 *     <Router.Route template="/users/:id">
 *       {params => <UserProfile id={params.id} />}
 *     </Router.Route>
 *     <Router.Route template="/">
 *       <HomePage />
 *     </Router.Route>
 *   </Router.Switch>
 * </Router>
 */
export class Router extends Component<Props> {
  static contextType = PreviewContext
  declare context: React.ContextType<typeof PreviewContext>

  static {
    registerNavigateHandler(url => Router.navigate(url), to => !!Router.current?.destination(to))
    ensureNavigateRequestListener()
  }

  static current: Router | null = null

  static Link = Link
  static Route = Route
  static Switch = Switch
  static Redirect = Redirect

  static async navigate(url: string): Promise<boolean> {
    const router = Router.current
    if (router !== null && !await router.canNavigate(url)) return false

    Router.#commitNavigation(url)
    return true
  }

  /**
   * Updates history, scroll position, and dispatches {@link NavigateEvent}.
   * Route guards run in {@link Router.navigate}; this performs the actual transition.
   * @param url The URL to navigate to
   */
  static #commitNavigation(url: string): void {
    const basisIndex = Router.current ? Router.current.#historyIndex + 1 : (Router.#historyIndexFromState() ?? 0) + 1
    window.history.pushState({ [HISTORY_BASIS_INDEX]: basisIndex }, '', url)
    if (Router.current) Router.current.#historyIndex = basisIndex
    if (!Router.current) Router.#handleNavigationScrolling(url)
    window.dispatchEvent(new NavigateEvent(url))
  }

  /**
   * Scroll after URL change (hash target or document top).
   * Used after navigation and when reacting to history updates (without dispatching).
   * @param url The URL to handle scrolling for
   */
  static #handleNavigationScrolling(url: string): void {
    const urlObj = new URL(url, window.location.origin)
    const hash = urlObj.hash

    if (hash) {
      const targetId = hash.slice(1)
      const targetElement = document.getElementById(targetId)
      if (targetElement) {
        targetElement.scrollIntoView()
        return
      }
    }
    window.scrollTo({ top: 0 })
  }

  static get serverSide() { return typeof window === 'undefined' }
  static get location() { return Router.serverSide ? new Location() : window.location }
  static get search() { return Router.serverSide ? '' : Router.location.search ?? '' }
  static get origin() { return Router.serverSide ? '' : Router.location.origin ?? '' }
  static get href() { return Router.serverSide ? '' : Router.location.href ?? '' }
  static get windowURL() {
    return Router.serverSide
      ? ''
      : Router.location.pathname + Router.location.search
  }

  static #historyIndexFromState(): number | null {
    if (Router.serverSide) return 0
    const raw = window.history.state as Record<string, unknown> | null
    return typeof raw?.[HISTORY_BASIS_INDEX] === 'number' ? raw[HISTORY_BASIS_INDEX] : null
  }

  #historyIndex = 0
  #lastAcceptedPathSearch = ''
  /** Whether the router has mounted and may use browser navigation state. */
  #mounted = false
  /**
   * While set, route matching uses this path+search instead of the real location so the previous
   * route stays mounted during an async popstate guard (dialog).
   */
  #pendingPopstateRenderPathSearch: string | null = null
  /** Cleared when the deferred `popstate` from {@link Router.#revertDeniedPopNavigation} never arrives. */
  #popstateIgnoreFallbackTimeoutId: ReturnType<typeof setTimeout> | null = null
  /** Skips one `popstate` emitted by `history.go` after a denied navigation revert. */
  #popstateIgnoreOne = false
  #routeComponent: RouteComponent | null = null

  async canNavigate(url: string): Promise<boolean> {
    return this.#canNavigateWithRoute(url, this.#routeComponent)
  }

  /**
   * Runs leave guards for the given route snapshot (used by popstate so the leaving page does not
   * change mid-await when the address bar already matches the destination).
   * @param url - Destination pathname+search being navigated to.
   * @param route - Leaving route instance captured before any intermediate re-render.
   * @returns Whether navigation may proceed.
   */
  async #canNavigateWithRoute(url: string, route: RouteComponent | null): Promise<boolean> {
    if (!route) return true

    if ('onBeforeNavigate' in route && typeof route.onBeforeNavigate === 'function') {
      return await route.onBeforeNavigate(url)
    }

    if ('dirty' in route && route.dirty) {
      return await this.#confirmDirtyNavigation()
    }

    return true
  }

  /**
   * Pin route matching to the last accepted URL only while awaiting a dirty-leave dialog.
   * @param route - Leaving route instance.
   * @returns True when the leaving route is dirty and must stay mounted during the discard prompt.
   */
  #routeNeedsRenderPinWhileGuarding(route: RouteComponent | null): boolean {
    return !!route && 'dirty' in route && route.dirty
  }

  componentDidMount(): void {
    Router.current = this
    this.#mounted = true
    this.#lastAcceptedPathSearch = this.props.url ?? Router.windowURL
    this.#historyIndex = Router.#historyIndexFromState() ?? 0
    if (!Router.serverSide) {
      const state = window.history.state as Record<string, unknown> | null
      if (typeof state?.[HISTORY_BASIS_INDEX] !== 'number') {
        const currentURL = `${Router.windowURL}${window.location.hash ?? ''}`
        window.history.replaceState({ ...state, [HISTORY_BASIS_INDEX]: this.#historyIndex }, '', currentURL)
      }
    }
    window.addEventListener(NavigateEvent.name, this.#handleNavigateEvent)
    window.addEventListener('popstate', this.#handlePopstate)
    window.addEventListener('beforeunload', this.#handleBeforeUnload)
    this.forceUpdate(() => {
      if (!window.location.hash) return
      requestAnimationFrame(() => {
        if (!window.scrollY) Router.#handleNavigationScrolling(window.location.href)
      })
    })
  }

  componentWillUnmount(): void {
    this.#mounted = false
    if (Router.current === this) Router.current = null

    this.#clearPopstateIgnoreFallbackTimeout()
    window.removeEventListener(NavigateEvent.name, this.#handleNavigateEvent)
    window.removeEventListener('popstate', this.#handlePopstate)
    window.removeEventListener('beforeunload', this.#handleBeforeUnload)
  }

  #handleNavigateEvent = (): void => {
    this.#lastAcceptedPathSearch = Router.windowURL
    this.#historyIndex = Router.#historyIndexFromState() ?? this.#historyIndex
    this.forceUpdate(() => {
      const { hash, href } = window.location
      if (!hash) {
        Router.#handleNavigationScrolling(href)
        return
      }
      // Heading IDs added by the page's MutationObserver are available before paint.
      requestAnimationFrame(() => {
        if (window.location.href === href) Router.#handleNavigationScrolling(href)
      })
    })
  }

  #clearPopstateIgnoreFallbackTimeout(): void {
    if (this.#popstateIgnoreFallbackTimeoutId !== null) {
      clearTimeout(this.#popstateIgnoreFallbackTimeoutId)
      this.#popstateIgnoreFallbackTimeoutId = null
    }
  }

  #handlePopstate = async (): Promise<void> => {
    if (Router.serverSide) return

    if (this.#popstateIgnoreOne) {
      this.#clearPopstateIgnoreFallbackTimeout()
      this.#popstateIgnoreOne = false
      this.#historyIndex = Router.#historyIndexFromState() ?? this.#historyIndex
      this.#lastAcceptedPathSearch = Router.windowURL
      this.#pendingPopstateRenderPathSearch = null
      this.forceUpdate()
      return
    }

    const attempted = Router.windowURL
    const attemptedIndex = Router.#historyIndexFromState()
    const delta = attemptedIndex === null ? -1 : attemptedIndex - this.#historyIndex
    if (attempted === this.#lastAcceptedPathSearch) {
      this.#historyIndex = attemptedIndex ?? this.#historyIndex
      this.forceUpdate()
      return
    }

    const leaving = this.#routeComponent
    if (attempted !== this.#lastAcceptedPathSearch) {
      if (this.#routeNeedsRenderPinWhileGuarding(leaving)) {
        this.#pendingPopstateRenderPathSearch = this.#lastAcceptedPathSearch
      }
      // Commit destination URL matching before awaiting leave guards (dirty leave keeps pin above).
      this.forceUpdate()
    }

    const route = leaving ?? this.#routeComponent

    let allowed: boolean
    try {
      allowed = await this.#canNavigateWithRoute(attempted, route)
    } catch (error) {
      this.#revertDeniedPopNavigation(delta)
      throw error
    }

    if (!allowed) {
      this.#revertDeniedPopNavigation(delta)
      return
    }

    this.#pendingPopstateRenderPathSearch = null
    this.#lastAcceptedPathSearch = attempted
    this.#historyIndex = attemptedIndex ?? this.#historyIndex
    if (Router.windowURL !== attempted) {
      Router.#commitNavigation(attempted)
    } else {
      this.forceUpdate()
    }
  }

  /**
   * Undo a disallowed browser history step without `pushState`, which would drop forward entries.
   * Browser POP cannot be cancelled before the URL changes, so this mirrors React Router's index/delta approach:
   * restore the URL with the inverse delta and ignore the corrective `popstate`.
   * @param delta - Difference between attempted and last accepted history indexes.
   */
  #revertDeniedPopNavigation(delta: number): void {
    if (Router.windowURL === this.#lastAcceptedPathSearch) return

    this.#clearPopstateIgnoreFallbackTimeout()

    if (delta === 0) {
      const state = window.history.state as Record<string, unknown> | null
      window.history.replaceState(
        { ...state, [HISTORY_BASIS_INDEX]: this.#historyIndex },
        '',
        this.#lastAcceptedPathSearch,
      )
      this.#pendingPopstateRenderPathSearch = null
      this.forceUpdate()
      return
    }

    this.#popstateIgnoreOne = true
    window.history.go(-delta)

    this.#popstateIgnoreFallbackTimeoutId = setTimeout(() => {
      this.#popstateIgnoreFallbackTimeoutId = null
      if (!this.#popstateIgnoreOne) return
      this.#popstateIgnoreOne = false
      this.#historyIndex = Router.#historyIndexFromState() ?? this.#historyIndex
      this.#lastAcceptedPathSearch = Router.windowURL
      this.#pendingPopstateRenderPathSearch = null
      this.forceUpdate()
    }, POPSTATE_IGNORE_FALLBACK_MS)
  }

  #confirmDirtyNavigation = async (): Promise<boolean> => {
    if (typeof window !== 'undefined' && window.overlayProvider) {
      return await Dialog.confirm({
        content: 'You have unsaved changes. Are you sure you want to leave this page?',
        intent: Dialog.Intent.Danger,
        labelCancel: 'Stay',
        labelConfirm: 'Discard changes',
        title: 'Discard unsaved changes?',
      })
    }

    return window.confirm('You have unsaved changes. Leave this page?')
  }

  #componentRef(node: React.ReactElement<Record<string, unknown>>): React.RefCallback<unknown> {
    const previousRef = (node.props.ref ??
      (node as React.ReactElement & { ref?: React.Ref<unknown> }).ref) as React.Ref<unknown> | undefined

    return value => {
      this.#routeComponent = isRouteComponent(value) ? value : null

      if (typeof previousRef === 'function') previousRef(value)
      else if (previousRef && typeof previousRef === 'object') {
        (previousRef as React.MutableRefObject<unknown>).current = value
      }
    }
  }

  #handleBeforeUnload = (event: BeforeUnloadEvent): void => {
    const route = this.#routeComponent
    if (!route || !('dirty' in route) || !(route as Editable).dirty) return

    event.preventDefault()
    event.returnValue = ''
  }

  #renderGuardedRoute(node: React.ReactNode): React.ReactNode {
    if (!React.isValidElement(node)) return node
    if (typeof node.type === 'string') return node

    return React.cloneElement(node, {
      ref: this.#componentRef(node as React.ReactElement<Record<string, unknown>>),
    } as Partial<typeof node.props>)
  }

  /**
   * Match once using the same route order and templates for navigation and metadata.
   * @param url - Path and query string.
   * @returns The first matching route and its parameters.
   */
  private match(url: string) {
    for (const child of React.Children.toArray(this.props.children)) {
      if (!React.isValidElement<Route<unknown>['props']>(child) || child.type !== Router.Route) continue
      const { template } = child.props
      const params = WILDCARD_ROUTES.includes(template) ? {} : parseTemplateURI(url, template)
      if (params || template === url) return { params: params ?? {}, route: child.props }
    }
    return undefined
  }

  /**
   * Resolve a link against the same routes used for navigation.
   * @param to - Destination including any fragment.
   * @returns The matched route and its canonical URL.
   */
  private destination(to: string) {
    if (Router.serverSide) return undefined
    if (!URL.canParse(to, Router.href)) return undefined
    const url = new URL(to, Router.href)
    if (url.origin !== Router.origin) return undefined
    const route = this.match(url.pathname + url.search)?.route
    if (!route || WILDCARD_ROUTES.includes(route.template)) return undefined
    return { route, url }
  }

  /**
   * Read metadata without invoking the destination's render callback.
   * @param to - Destination including any fragment.
   * @returns The requested excerpt or undefined for an ordinary destination.
   */
  resolvePreview = (to: string): LinkPreview | undefined => {
    const destination = this.destination(to)
    if (!destination || destination.route.redirectTo) return undefined
    const { route, url } = destination
    const component = route.component ?? (React.isValidElement(route.children) ? route.children.type : undefined)
    const previews = (component as { previews?: Record<string, LinkPreview | CompiledExcerpt> })?.previews
    if (!previews) return undefined
    try {
      const id = decodeURIComponent(url.hash.slice(1))
      if (!Object.hasOwn(previews, id)) return undefined
      const excerpt = previews[id]
      const { content, title } = excerpt
      if (typeof content !== 'function') return excerpt as LinkPreview
      return {
        get content() { return content(url.pathname + url.search) },
        title,
      }
    } catch {
      return undefined
    }
  }

  /**
   * Renders the matching route
   * @returns The rendered route or null if no match
   */
  renderRoute = (): React.ReactNode | null => {
    /*
     * During hydration, use SSR URL if available, otherwise use window URL
     * This ensures server and client render the same route
     */
    const currentURL = this.#pendingPopstateRenderPathSearch ??
      this.props.url ??
      (this.#mounted ? Router.windowURL : undefined)
    // A catch-all must not redirect before the initial browser URL is available.
    if (currentURL === undefined) return null
    const match = this.match(currentURL)
    if (!match) return null
    const { children, redirectTo } = match.route
    if (redirectTo) return <Router.Redirect to={redirectTo} />
    if (typeof children === 'function') return this.#renderGuardedRoute(children(match.params))
    if (React.isValidElement(children)) return this.#renderGuardedRoute(children)
    return null
  }

  render(): React.ReactNode {
    return (
      <PreviewContext.Provider value={this.context ?? this.resolvePreview}>
        {this.renderRoute()}
      </PreviewContext.Provider>
    )
  }
}
