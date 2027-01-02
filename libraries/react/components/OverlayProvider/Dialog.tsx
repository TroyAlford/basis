import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent, MutableRefObject, ReactElement, ReactNode, RefObject, SyntheticEvent } from 'react'
import { cloneElement, createElement, createRef, isValidElement } from 'react'
import { classNames } from '../../../utilities/functions/classNames'
import { IconBase } from '../../icons/IconBase/IconBase'
import { Intent as IntentIcon } from '../../icons/Intent'
import { Intent } from '../../types/Intent'
import { Keyboard } from '../../types/Keyboard'
import { Button } from '../Button/Button'
import { Component } from '../Component/Component'
import type { editorClassBrand } from '../Editor/Editor'
import { Editor } from '../Editor/Editor'
import { dialogDefaultButtonIndex } from './DialogKeyboard.ts'
import type { OverlayLifecycle } from './OverlayLifecycle'
import { requireOverlayProvider } from './REQUIRED_MESSAGE.ts'

import './Dialog.styles.ts'

/** Class name shape accepted by Basis components. */
export type OverlayClassName = string | Set<string> | Record<string, boolean | (() => boolean)>

type DialogButtonDefinition<T> =
  | { action?: never, intent?: Intent, label: ReactNode, resolve: () => T, value?: never }
  | { action?: never, intent?: Intent, label: ReactNode, resolve?: never, value: T | false }
  | { action: () => void | Promise<void>, intent?: Intent, label: ReactNode, resolve?: never, value?: never }

type DialogButtonElement<T> = ReactElement<{
  'children'?: ReactNode,
  'data-intent'?: Intent,
  'data-value': T | false,
  'disabled'?: boolean,
  'onActivate'?: (event: SyntheticEvent) => void,
  'type'?: unknown,
}>

/** A dialog footer action: a resolving value, a resolving callback, JSX, or a persistent action. */
export type DialogButton<T> = DialogButtonDefinition<T> | DialogButtonElement<T>

/** Options accepted by {@link Dialog.open}. */
export interface DialogOptions<T = boolean> extends OverlayLifecycle<T> {
  /** Footer buttons. Omit or pass an empty array for the historical Cancel / OK default. */
  buttons?: DialogButton<T>[],
  /** Shell class name. Basis always owns the header, body, and footer chrome. */
  className?: OverlayClassName,
  /** Dialog body. */
  content?: ReactNode,
  /** Dialog header icon. Defaults from `intent` when omitted. */
  icon?: (typeof IconBase) | ReactNode,
  /** Dialog shell intent. Defaults to {@link Intent.Primary}. */
  intent?: Intent,
  /** Shell style. */
  style?: CSSProperties,
  /** Dialog title. */
  title?: ReactNode,
}

/** Backwards-compatible public name for {@link Dialog.open} request options. */
export type IDialog<T = boolean> = DialogOptions<T>

/** Public handle returned by every dialog helper. */
export interface DialogHandle<T> extends Promise<T | false> {
  /** Abandon the dialog through the shared dismissal guard. */
  dismiss(): Promise<boolean>,
  /** Stable identity for the mounted dialog row. */
  readonly id: string,
  /** Complete the dialog with a value through the shared resolution guard. */
  resolve(value: T): Promise<boolean>,
  /** Patch the same mounted dialog; omitted fields are retained. */
  update(options: Partial<DialogOptions<T>>): void,
}

/**
 * Type-only constructor constraint for concrete editor classes. The editor brand and public
 * `current`/`props` members give the constraint editor-specific identity without expanding
 * `Editor`'s generic type arguments, which exceeds TypeScript's instantiation depth.
 */
type EditorClass = new (...args: never[]) => {
  readonly current: unknown,
  readonly [editorClassBrand]: true,
  readonly props: object,
}

/** The full value type carried by an `Editor<T>` subclass constructor. */
export type EditorValueOf<C extends EditorClass> = InstanceType<C>['current']

/** The React props declared by an `Editor<T>` subclass constructor. */
export type EditorPropsOf<C extends EditorClass> = InstanceType<C>['props']

/** Editor props accepted when opening an editor dialog (the value comes positionally). */
export type DialogEditorInitialProps<C extends EditorClass> =
  Partial<Omit<EditorPropsOf<C>, 'value' | 'initialValue'>>

/** Editor props accepted by a handle update, including a deliberate full `value` patch. */
export type DialogEditorUpdateProps<C extends EditorClass> =
  Partial<Omit<EditorPropsOf<C>, 'initialValue'>>

/** Options accepted by {@link Dialog.editor}. */
export interface DialogEditorOptions<Value, Props extends object = object> extends OverlayLifecycle<Value> {
  /** Shell class name. */
  className?: OverlayClassName,
  /** Dialog header icon. Defaults from `intent` when omitted. */
  icon?: (typeof IconBase) | ReactNode,
  /** Dialog shell intent. Defaults to {@link Intent.Primary}. */
  intent?: Intent,
  /** Initial editor props. The value comes from the positional `initialValue` argument. */
  props?: Props,
  /** Shell style. */
  style?: CSSProperties,
  /** Dialog title. */
  title?: ReactNode,
}

/**
 * Update options for an editor dialog handle. Shell/lifecycle options are allowed; replacing
 * the editor content, constructor, or initial baseline is forbidden.
 */
export type DialogEditorUpdate<C extends EditorClass> =
  Pick<
    Partial<DialogOptions<EditorValueOf<C>>>,
    | 'buttons'
    | 'className'
    | 'icon'
    | 'intent'
    | 'onDismissed'
    | 'onDismissing'
    | 'onError'
    | 'onResolved'
    | 'onResolving'
    | 'style'
    | 'title'
  >
  & {
    /** Editor content cannot be replaced through the handle. */
    content?: never,
    /** The editor constructor cannot be replaced through the handle. */
    editor?: never,
    /** Partial editor prop patch. A full `value` deliberately replaces the working value. */
    props?: DialogEditorUpdateProps<C>,
  }

/**
 * Public handle returned by {@link Dialog.editor}: the same native Promise-backed handle,
 * with the unrestricted dialog `update` replaced by the editor-specific contract.
 */
export type DialogEditorHandle<C extends EditorClass> =
  Omit<DialogHandle<EditorValueOf<C>>, 'update'>
  & {
    /** Patch editor shell options or typed editor props without replacing the editor. */
    update(options: DialogEditorUpdate<C>): void,
  }

/** Fully normalized request handed from a dialog helper to {@link OverlayProvider}. */
export interface DialogRequest<T = unknown> extends DialogOptions<T> {
  buttons: DialogButton<T>[],
  content: ReactNode,
  editor?: {
    Component: EditorClass,
    initialValue: T,
    props: Record<string, unknown>,
    ref: RefObject<Editor<unknown> | null>,
  },
}

/** Options for the object form of {@link Dialog.confirm}. */
export interface DialogConfirmOptions extends OverlayLifecycle<boolean> {
  /** Shell class name. */
  className?: OverlayClassName,
  /** Confirmation body. */
  content?: ReactNode,
  /** Dialog header icon. Defaults from `intent` when omitted. */
  icon?: (typeof IconBase) | ReactNode,
  /** Dialog shell intent. Defaults to {@link Intent.Primary}. */
  intent?: Intent,
  /** Cancel / negative label. */
  labelCancel?: ReactNode,
  /** Confirm / affirmative label. */
  labelConfirm?: ReactNode,
  /** Shell style. */
  style?: CSSProperties,
  /** Dialog title. */
  title?: ReactNode,
}

interface Props<T = unknown> extends DialogOptions<T> {
  /** Whether this dialog currently receives keyboard and backdrop interactions. */
  active: boolean,
  /** Whether a persistent action is in flight. */
  busy: boolean,
  /** Normalized footer buttons. */
  buttons: DialogButton<T>[],
  /** Normalized body. */
  content: ReactNode,
  /** Stable row id. */
  id: string,
  /** Native dialog node reference. */
  nodeRef: RefObject<HTMLDialogElement | null>,
  /** Called when a footer button is activated. */
  onActivateButton: (button: DialogButton<T>, index: number) => void,
  /** Called when Escape, native cancel, or a backdrop click requests dismissal. */
  onRequestDismiss: () => void,
}

/**
 * Whether a request value is a dialog options object rather than JSX/content shorthand.
 * React elements, arrays, strings, numbers, and other primitives are content.
 * @param value - Candidate request.
 * @returns True for a plain options object.
 */
function isDialogOptions(value: unknown): value is Partial<DialogOptions<unknown>> {
  return typeof value === 'object'
    && value !== null
    && !Array.isArray(value)
    && !isValidElement(value)
}

/**
 * Default Cancel / OK buttons for the options-object form of {@link Dialog.open}.
 * @returns New button definitions.
 */
function defaultButtons<T>(): DialogButton<T>[] {
  return [
    { intent: Intent.Default, label: 'Cancel', value: false },
    { intent: Intent.Primary, label: 'OK', value: true },
  ] as DialogButton<T>[]
}

/**
 * Register an editor dialog through the shared provider lifecycle.
 * @param EditorComponent - Editor subclass (validated with {@link Editor.isEditor}).
 * @param initialValue - Shallow partial starting value and dirty baseline.
 * @param options - Shell options and initial typed editor props.
 * @returns An awaitable editor handle with restricted updates.
 */
function openEditorDialog<C extends EditorClass>(
  EditorComponent: C,
  initialValue: NoInfer<Partial<EditorValueOf<C>>>,
  options: DialogEditorOptions<EditorValueOf<C>, DialogEditorInitialProps<C>> = {},
): DialogEditorHandle<C> {
  const provider = requireOverlayProvider()

  if (!Editor.isEditor(EditorComponent)) {
    throw new Error('Dialog.editor: expected an Editor subclass constructor')
  }

  type Value = EditorValueOf<C>

  const { intent = Intent.Primary, props = {}, ...shell } = options
  const initialize = (EditorComponent as unknown as {
    initialize: (value: Partial<Value>) => Value,
  }).initialize
  const initial = initialize.call(EditorComponent, initialValue)
  const editorProps: Record<string, unknown> = { ...props }
  delete editorProps.value
  const ref = createRef<Editor<unknown>>()

  const handle = provider.openDialog<Value>({
    ...shell,
    buttons: [
      {
        intent,
        label: 'OK',
        resolve: () => {
          if (!ref.current) throw new Error('Dialog.editor: editor is not mounted')
          return ref.current.current as Value
        },
      },
      { intent: Intent.Default, label: 'Cancel', value: false as Value },
    ],
    content: null,
    editor: { Component: EditorComponent, initialValue: initial, props: editorProps, ref },
    intent,
  })

  return handle as unknown as DialogEditorHandle<C>
}

/**
 * Native `<dialog>` host row (mounted by {@link OverlayProvider}) plus static `Dialog.open`,
 * `Dialog.confirm`, `Dialog.choice`, and `Dialog.editor` entry points.
 */
export class Dialog extends Component<Props<unknown>, HTMLDialogElement> {
  static displayName = 'Dialog'

  static readonly Intent = Intent

  /**
   * Open a dialog. Pass an options object for the historical Cancel / OK defaults, or raw
   * JSX/content shorthand for a handle-only dialog with no implicit footer.
   * @param request - Options object, or JSX/content shorthand.
   * @returns An awaitable, updateable handle.
   */
  static open(): DialogHandle<boolean>
  static open<T = boolean>(request: ReactNode | Partial<DialogOptions<T>>): DialogHandle<T>
  static open<T = boolean>(request?: ReactNode | Partial<DialogOptions<T>>): DialogHandle<T> {
    const provider = requireOverlayProvider()

    if (request === undefined) {
      return provider.openDialog<T>({ buttons: defaultButtons<T>(), content: null })
    }

    if (isDialogOptions(request)) {
      const buttons = Array.isArray(request.buttons) && request.buttons.length > 0
        ? request.buttons as DialogButton<T>[]
        : defaultButtons<T>()

      return provider.openDialog<T>({
        ...request,
        buttons,
        content: request.content ?? null,
      })
    }

    return provider.openDialog<T>({
      buttons: [],
      content: request as ReactNode,
    })
  }

  /**
   * Ask a question with optional labels. The string form is a two-choice specialization
   * (Yes / No); the object form preserves the historical Cancel / OK semantics.
   * @param request - Question content, or confirmation options.
   * @returns An awaitable, updateable boolean handle.
   */
  static confirm(question: ReactNode): DialogHandle<boolean>
  static confirm(options?: DialogConfirmOptions): DialogHandle<boolean>
  static confirm(request?: ReactNode | DialogConfirmOptions): DialogHandle<boolean> {
    if (request === undefined || isDialogOptions(request)) {
      const {
        className,
        content,
        icon,
        intent = Dialog.Intent.Primary,
        labelCancel: cancelLabel = 'Cancel',
        labelConfirm: confirmLabel = 'OK',
        onDismissed,
        onDismissing,
        onError,
        onResolved,
        onResolving,
        style,
        title,
      } = (request ?? {}) as DialogConfirmOptions

      return Dialog.open<boolean>({
        buttons: [
          { intent, label: confirmLabel, value: true },
          { intent: Dialog.Intent.Default, label: cancelLabel, value: false },
        ],
        className,
        content,
        icon,
        intent,
        onDismissed,
        onDismissing,
        onError,
        onResolved,
        onResolving,
        style,
        title,
      })
    }

    return Dialog.open<boolean>({
      buttons: [
        { intent: Dialog.Intent.Primary, label: 'Yes', resolve: () => true },
        { intent: Dialog.Intent.Default, label: 'No', resolve: () => false },
      ],
      content: request as ReactNode,
    })
  }

  /**
   * Render one resolving button per `[value, label]` pair, in input order.
   * @param question - Dialog content.
   * @param choices - Ordered value / label tuples.
   * @returns An awaitable, updateable handle whose result is the selected value or `false`.
   */
  static choice<const Choices extends readonly (
    readonly [unknown, ReactNode])[]>(
    question: ReactNode,
    choices: Choices,
  ): DialogHandle<Choices[number][0]> {
    if (choices.length === 0) {
      throw new Error('Dialog.choice: at least one choice is required.')
    }

    type Value = Choices[number][0]
    const buttons = choices.map(([value, label]) => ({
      label,
      resolve: () => value,
    })) as DialogButton<Value>[]

    return Dialog.open<Value>({ buttons, content: question })
  }

  /**
   * Open a dialog whose body is an {@link Editor} subclass. `T` is inferred only from the
   * concrete editor constructor, including inherited subclasses, never from `initialValue`.
   * The editor's explicit `initialize` contract completes shallow partial input, and its dirty
   * state is guarded by default.
   * @param EditorComponent - Editor subclass (validated with {@link Editor.isEditor}).
   * @param initialValue - Shallow partial starting value and dirty baseline.
   * @param options - Shell options and initial typed editor props.
   * @returns An awaitable editor handle with restricted updates.
   */
  static editor<C extends EditorClass>(
    EditorComponent: C,
    initialValue: NoInfer<Partial<EditorValueOf<C>>>,
    options: DialogEditorOptions<EditorValueOf<C>, DialogEditorInitialProps<C>> = {},
  ): DialogEditorHandle<C> {
    return openEditorDialog(EditorComponent, initialValue, options)
  }

  #escapeCloseHandled = false

  #unmounted = false

  #dialogNode: HTMLDialogElement | null = null

  /**
   * Attach modal listeners to the native `<dialog>` root only and keep the row's ref current.
   * @param node - The dialog element from the root ref, or null on unmount.
   */
  #setDialogNode(node: HTMLDialogElement | null): void {
    if (node === this.#dialogNode) return

    const previous = this.#dialogNode
    previous?.removeEventListener('keydown', this.#boundNativeEscapeKeyDown)
    previous?.removeEventListener('cancel', this.#handleNativeCancel)
    previous?.removeEventListener('click', this.#handleClick)
    this.#dialogNode = node

    if (!node || node.tagName !== 'DIALOG') return

    node.addEventListener('keydown', this.#boundNativeEscapeKeyDown)
    node.addEventListener('cancel', this.#handleNativeCancel)
    node.addEventListener('click', this.#handleClick)
  }

  #boundNativeEscapeKeyDown = (event: Event): void => {
    if (event.defaultPrevented) return
    if (!(event instanceof KeyboardEvent) || event.key !== Keyboard.Escape) return
    this.#handleKeyboardShortcut(event)
  }

  #handleNativeCancel = (event: Event): void => {
    event.preventDefault()
    if (!this.props.active) return
    if (this.#escapeCloseHandled) return
    this.props.onRequestDismiss()
  }

  #handleClick = (event: MouseEvent): void => {
    if (!this.props.active) return

    const node = this.#dialogNode
    if (!node || event.target !== node) return

    const rect = node.getBoundingClientRect()
    const inside = event.clientX >= rect.left
      && event.clientX <= rect.right
      && event.clientY >= rect.top
      && event.clientY <= rect.bottom

    if (inside) return

    event.preventDefault()
    this.props.onRequestDismiss()
  }

  #bindDialogRef = (node: HTMLDialogElement | null): void => {
    const { nodeRef } = this.props
    if (nodeRef) (nodeRef as MutableRefObject<HTMLDialogElement | null>).current = node
    this.#setDialogNode(node)
    if (node) this.#syncModalOpenState()
  }

  componentDidMount(): void {
    super.componentDidMount()
    this.#syncModalOpenState()
  }

  componentDidUpdate(prevProps: Readonly<Props<unknown>>, prevState: Readonly<object>): void {
    super.componentDidUpdate(prevProps, prevState)
    if (prevProps.id !== this.props.id) this.#syncModalOpenState()
  }

  componentWillUnmount(): void {
    this.#unmounted = true
    this.#setDialogNode(null)
    super.componentWillUnmount()
  }

  override render(): ReactNode {
    const Tag = this.tag
    const { className } = this.props

    return (
      <Tag
        ref={this.#bindDialogRef}
        {...this.attributes}
        className={classNames(className, this.classNames)}
      >
        {this.content()}
      </Tag>
    )
  }

  #syncModalOpenState(): void {
    if (this.#unmounted) return

    const node = this.#dialogNode ?? this.rootNode as HTMLDialogElement | null
    if (!node) {
      requestAnimationFrame(() => this.#syncModalOpenState())
      return
    }

    if (!node.open) {
      if (typeof node.showModal === 'function') node.showModal()
      else node.setAttribute('open', '')
    }

    if (!node.contains(document.activeElement)) node.focus()
  }

  get attributes() {
    const attributes = { ...super.attributes } as Record<string, unknown>
    delete attributes.content
    delete attributes.title

    return {
      ...attributes,
      'data-active': this.props.active,
      'data-intent': this.props.intent ?? Dialog.Intent.Default,
      'onKeyDown': this.#handleKeyDown,
      'tabIndex': -1,
    }
  }

  #activateButtonAt = (index: number): void => {
    const button = this.props.buttons[index]
    if (!button) return
    this.props.onActivateButton(button, index)
  }

  #handleKeyDown = (event: ReactKeyboardEvent<HTMLDialogElement>): void => {
    this.#handleKeyboardShortcut(event)
  }

  #handleKeyboardShortcut(event: KeyboardEvent | ReactKeyboardEvent<HTMLDialogElement>): void {
    if (event.defaultPrevented) return
    if (!this.props.active) return

    if (event.key === Keyboard.Escape) {
      event.preventDefault()
      this.#escapeCloseHandled = true
      this.props.onRequestDismiss()
      queueMicrotask(() => { this.#escapeCloseHandled = false })
      return
    }

    if (event.key !== Keyboard.Enter) return
    if (event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return
    if (this.props.busy) return

    const index = dialogDefaultButtonIndex(this.props.buttons)
    if (index === null) return

    event.preventDefault()
    this.#activateButtonAt(index)
  }

  get tag() {
    return 'dialog' as const
  }

  get icon(): ReactNode {
    const intent = this.props.intent ?? Dialog.Intent.Default
    if (this.props.icon) {
      return (this.props.icon?.constructor?.name === IconBase.name)
        // @ts-expect-error - TS doesn't like the SVGProps definitions
        ? createElement(this.props.icon, {})
        : this.props.icon as ReactNode
    }
    return <IntentIcon intent={intent} />
  }

  /**
   * Whether this dialog has header content to render.
   * @returns True when a title, explicit icon, or intent glyph supplies the header.
   */
  #hasHeader(): boolean {
    const { icon, title } = this.props
    const intent = this.props.intent ?? Dialog.Intent.Default
    const hasTitle = title !== null && title !== undefined && title !== false && title !== ''

    return Boolean(icon) || hasTitle || intent === Dialog.Intent.Danger || intent === Dialog.Intent.Success
  }

  content(): ReactNode {
    const { buttons, content, title } = this.props

    return (
      <>
        {this.#hasHeader() && (
          <header>
            {this.icon}
            {title}
          </header>
        )}
        <section>
          {content}
        </section>
        {buttons.length > 0 ? (
          <footer>
            {buttons.map((button, index) => this.renderButton(button, index))}
          </footer>
        ) : (
          <footer data-mobile-only="">
            <Button disabled={this.props.busy} onActivate={this.props.onRequestDismiss}>Close</Button>
          </footer>
        )}
      </>
    )
  }

  private renderButton(button: DialogButton<unknown>, index: number): ReactNode {
    const { busy, onActivateButton } = this.props

    if (isValidElement(button)) {
      const props = button.props
      return cloneElement(button, {
        'data-intent': props['data-intent'] ?? Dialog.Intent.Default,
        'disabled': busy || props.disabled,
        'key': index,
        'onActivate': (event: SyntheticEvent) => {
          props.onActivate?.(event)
          onActivateButton(button, index)
        },
        'type': props.type ?? Button.Type.Button,
      } as Partial<typeof props> & { key: number })
    }

    return (
      <Button
        key={index}
        data-intent={button.intent ?? Dialog.Intent.Default}
        disabled={busy}
        type={Button.Type.Button}
        onActivate={() => onActivateButton(button, index)}
      >
        {button.label}
      </Button>
    )
  }
}
