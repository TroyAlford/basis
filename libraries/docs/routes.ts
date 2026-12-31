import type { LinkPreview, PreviewResolver } from 'basis/react'
import { buildDocumentationNavigation } from 'basis/react'
import type { ComponentType } from 'react'
import * as AiDoc from '../../docs/ai.mdx'
import * as ArchitectureDoc from '../../docs/architecture.mdx'
import * as BuildPluginsDoc from '../../docs/build-plugins.mdx'
import * as CiDoc from '../../docs/ci.mdx'
import * as CliDoc from '../../docs/cli.mdx'
import * as ComplianceDoc from '../../docs/compliance.mdx'
import * as ConfigurationDoc from '../../docs/configuration.mdx'
import * as ContributingDoc from '../../docs/contributing.mdx'
import * as EngineeringPrinciplesDoc from '../../docs/engineering-principles.mdx'
import * as EslintDoc from '../../docs/eslint.mdx'
import * as GuidesDoc from '../../docs/guides.mdx'
import * as HomeDoc from '../../docs/index.mdx'
import * as InstallationDoc from '../../docs/installation.mdx'
import * as LoggingDoc from '../../docs/logging.mdx'
import * as OAuthDoc from '../../docs/oauth.mdx'
import * as ReferenceDoc from '../../docs/reference.mdx'
import * as ReviewDoc from '../../docs/review.mdx'
import * as AuthoringDoc from '../../docs/server/authoring.mdx'
import * as AuthorizationDoc from '../../docs/server/authorization.mdx'
import * as DatabaseDoc from '../../docs/server/database.mdx'
import * as ServerDoc from '../../docs/server/index.mdx'
import * as QueryLanguageDoc from '../../docs/server/query-language.mdx'
import * as SchemaDoc from '../../docs/server/schema.mdx'
import * as TestingDoc from '../../docs/testing.md'
import * as TypeScriptDoc from '../../docs/typescript.mdx'
import * as UtilitiesDoc from '../../docs/utilities.mdx'
import * as WorkspacesDoc from '../../docs/workspaces.mdx'
import { AutoCompleteDocs } from './pages/AutoComplete.docs.tsx'
import { AwaitDocs } from './pages/Await.docs.tsx'
import { ButtonDocs } from './pages/Button.docs.tsx'
import { CarouselDocs } from './pages/Carousel.docs.tsx'
import { CheckboxEditorDocs } from './pages/CheckboxEditor.docs.tsx'
import { ComponentDocs } from './pages/Component.docs.tsx'
import { CssLintingDocs } from './pages/CssLinting.docs.tsx'
import { DialogDocs } from './pages/Dialog.docs.tsx'
import { DropdownMenuDocs } from './pages/DropdownMenu.docs.tsx'
import { EditorDocs } from './pages/Editor.docs.tsx'
import { EnumEditorDocs } from './pages/EnumEditor.docs.tsx'
import { HotkeyDocs } from './pages/Hotkey.docs.tsx'
import { HTMLCommentDocs } from './pages/HTMLComment.docs.tsx'
import { IconsDocs } from './pages/Icons.docs.tsx'
import { ImageDocs } from './pages/Image.docs.tsx'
import { MarkdownLintingDocs } from './pages/MarkdownLinting.docs.tsx'
import { MenuDocs } from './pages/Menu.docs.tsx'
import { MermaidDocs } from './pages/Mermaid.docs.tsx'
import { MixinsDocs } from './pages/Mixins.docs.tsx'
import { NotificationDocs } from './pages/Notification.docs.tsx'
import { NumberEditorDocs } from './pages/NumberEditor.docs.tsx'
import { OAuthPreviewDocs } from './pages/OAuthPreview.docs.tsx'
import { OptionGroupDocs } from './pages/OptionGroup.docs.tsx'
import { OverlayProviderDocs } from './pages/OverlayProvider.docs.tsx'
import { OverviewDocs } from './pages/Overview.docs.tsx'
import { RouterDocs } from './pages/Router.docs.tsx'
import { TableDocs } from './pages/Table.docs.tsx'
import { TagDocs } from './pages/Tag.docs.tsx'
import { TagsEditorDocs } from './pages/TagsEditor.docs.tsx'
import { TextEditorDocs } from './pages/TextEditor.docs.tsx'
import { ThemeDocs } from './pages/Theme.docs.tsx'
import { ToggleEditorDocs } from './pages/ToggleEditor.docs.tsx'
import { ToolbarDocs } from './pages/Toolbar.docs.tsx'
import { TooltipDocs } from './pages/Tooltip.docs.tsx'

/** A navigable documentation page. */
interface Page {
  /** The component to render */
  component: ComponentType<unknown>,
  /** Whether this is the default/home page */
  default?: boolean,
  /** Whether the component is a Markdown/MDX article discovered by the docs build */
  markdown?: boolean,
  /** Parent route for nested navigation */
  parent?: string,
  /** The path for the route */
  path: string,
  /** Static article and section previews from the Markdown loader. */
  previews?: Record<string, LinkPreview>,
  /** Pages are navigable entries. */
  section?: false,
  /** The title to display in navigation */
  title: string,
}

/** A documentation page or a non-clickable navigation heading. */
export type DocRoute = Page | {
  /** Section headings are top-level navigation entries. */
  parent?: never,
  /** A stable key for the section heading */
  path: string,
  /** Render a non-clickable section heading */
  section: true,
  /** The title to display in navigation */
  title: string,
}

/**
 * Avoids TS2589 when doc page classes extend {@link Editor} with deep generics.
 * @param path - Stable route or heading key.
 * @param title - Navigation label.
 * @param component - Page constructor.
 * @returns A navigable component page.
 */
function page(path: string, title: string, component: unknown): Page {
  return { component: component as ComponentType<unknown>, path, title }
}

/**
 * @param path - Stable route or heading key.
 * @param title - Navigation label.
 * @param component - Compiled Markdown module.
 * @param component.default - Page constructor.
 * @param component.previews - Article and section excerpts.
 * @param home - Whether to use this as the default page.
 * @returns A Markdown article discovered by the build.
 */
function article(
  path: string,
  title: string,
  component: { default: unknown, previews: Record<string, LinkPreview> },
  home = false,
): Page {
  return { ...page(path, title, component.default), default: home, markdown: true, previews: component.previews }
}

/**
 * @param path - Stable route or heading key.
 * @param title - Navigation label.
 * @param children - Pages in navigation order.
 * @returns A heading and its ordered pages.
 */
function section(path: string, title: string, children: Page[]): DocRoute[] {
  return [
    { path, section: true, title },
    ...children.map(child => ({ ...child, parent: path })),
  ]
}

/**
 * The documentation route inventory and navigation order.
 *
 * Section entries are headings, not links. The order is authoritative: the
 * live app and static build both use the same navigation tree.
 */
export const routes = [
  ...section('section:philosophy', 'Philosophy', [
    article('/', 'Why Basis', HomeDoc, true),
    article('/engineering-principles', 'Engineering Principles', EngineeringPrinciplesDoc),
    article('/architecture', 'Architecture', ArchitectureDoc),
  ]),
  ...section('section:getting-started', 'Getting Started', [
    article('/installation', 'Installation', InstallationDoc),
    article('/guides', 'Guides', GuidesDoc),
    article('/reference', 'Reference', ReferenceDoc),
  ]),
  ...section('section:server', 'Server & Core Libraries', [
    article('/server', 'Server', ServerDoc),
    article('/server/database', 'Database & Transactions', DatabaseDoc),
    article('/server/authorization', 'Authorization & Row-Level Security', AuthorizationDoc),
    article('/server/authoring', 'Typed Authoring & Generated Products', AuthoringDoc),
    article('/server/schema', 'Schema Inspection & Planning', SchemaDoc),
    article('/server/query-language', 'Query Language', QueryLanguageDoc),
    article('/configuration', 'Configuration', ConfigurationDoc),
    article('/logging', 'Logging', LoggingDoc),
    article('/oauth', 'OAuth', OAuthDoc),
    page('/oauth/preview', 'OAuth Preview', OAuthPreviewDocs),
    article('/utilities', 'Utilities', UtilitiesDoc),
  ]),
  ...section('section:react-foundations', 'React Foundations', [
    page('/react', 'React overview', OverviewDocs),
    page('/components/component', 'Component', ComponentDocs),
    page('/components/editor', 'Editor', EditorDocs),
    page('/icons', 'Icons', IconsDocs),
    page('/mixins', 'Mixins', MixinsDocs),
    page('/components/router', 'Router', RouterDocs),
    page('/components/theme', 'Theme', ThemeDocs),
  ]),
  ...section('section:react-components', 'React Components', [
    page('/components/auto-complete', 'AutoComplete', AutoCompleteDocs),
    page('/components/await', 'Await', AwaitDocs),
    page('/components/button', 'Button', ButtonDocs),
    page('/components/carousel', 'Carousel', CarouselDocs),
    page('/components/checkbox-editor', 'CheckboxEditor', CheckboxEditorDocs),
    page('/components/dialog', 'Dialog', DialogDocs),
    page('/components/dropdown-menu', 'DropdownMenu', DropdownMenuDocs),
    page('/components/enum-editor', 'EnumEditor', EnumEditorDocs),
    page('/components/hotkey', 'Hotkey', HotkeyDocs),
    page('/components/html-comment', 'HTMLComment', HTMLCommentDocs),
    page('/components/image', 'Image', ImageDocs),
    page('/components/menu', 'Menu', MenuDocs),
    page('/components/mermaid', 'Mermaid', MermaidDocs),
    page('/components/notification', 'Notification', NotificationDocs),
    page('/components/number-editor', 'NumberEditor', NumberEditorDocs),
    page('/components/option-group', 'OptionGroup', OptionGroupDocs),
    page('/components/overlay-provider', 'OverlayProvider', OverlayProviderDocs),
    page('/components/table', 'Table', TableDocs),
    page('/components/tag', 'Tag', TagDocs),
    page('/components/tags-editor', 'TagsEditor', TagsEditorDocs),
    page('/components/text-editor', 'TextEditor', TextEditorDocs),
    page('/components/toggle-editor', 'ToggleEditor', ToggleEditorDocs),
    page('/components/toolbar', 'Toolbar', ToolbarDocs),
    page('/components/tooltip', 'Tooltip', TooltipDocs),
  ]),
  ...section('section:developer-tooling', 'Development & Tooling', [
    article('/cli', 'CLI', CliDoc),
    article('/eslint', 'ESLint', EslintDoc),
    page('/css-linting', 'CSS Linting', CssLintingDocs),
    page('/markdown-linting', 'Markdown Linting', MarkdownLintingDocs),
    article('/compliance', 'Component Compliance', ComplianceDoc),
    article('/typescript', 'TypeScript', TypeScriptDoc),
    article('/build-plugins', 'Build Plugins & Serve', BuildPluginsDoc),
    article('/testing', 'Testing & Visual Snapshots', TestingDoc),
    article('/review', 'Code Review', ReviewDoc),
    article('/ai', 'AI Guidance', AiDoc),
    article('/workspaces', 'Workspaces', WorkspacesDoc),
    article('/ci', 'Portable CI contract', CiDoc),
    article('/contributing', 'Contributing', ContributingDoc),
  ]),
]

/** Navigable entries in publication order. */
export const pages = routes.filter((route): route is Page => !route.section)
/** The designated home page, falling back to the first page. */
export const defaultRoute = pages.find(route => route.default) ?? pages[0]

/** Navigation shared by the live application and static site. */
export const navigation = buildDocumentationNavigation(routes.map(route => ({
  href: route.path,
  parent: route.parent,
  section: route.section,
  title: route.title.split('/').pop() ?? route.title,
})))

/**
 * Resolve only published Markdown destinations, including their exact heading anchors.
 * @param href - Local article URL with an optional fragment.
 * @returns The matching excerpt, if any.
 */
export const resolvePreview: PreviewResolver = href => {
  const url = new URL(href, window.location.href)
  if (url.origin !== window.location.origin) return undefined
  const route = pages.find(entry => entry.path === url.pathname)
  const id = decodeURIComponent(url.hash.slice(1))
  if (!route?.previews || !Object.hasOwn(route.previews, id)) return undefined
  return route.previews[id]
}
