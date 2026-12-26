import type * as React from 'react'
import type { IOverflow } from '../../mixins/Overflow'
import { Overflow, OverflowMode } from '../../mixins/Overflow'
import type { Mixin } from '../../types/Mixin'
import { Component } from '../Component/Component'

import './Toolbar.styles.ts'

interface DividerProps {
  children?: React.ReactNode,
}

/**
 * A vertical separator between Toolbar groups.
 * Inside the overflow flyout it is laid out as a horizontal separator.
 */
export class ToolbarDivider extends Component<DividerProps> {
  static displayName = 'Toolbar.Divider'

  override get tag(): 'hr' { return 'hr' }

  override get attributes() {
    return {
      ...super.attributes,
      'aria-orientation': 'vertical',
      'role': 'separator',
    }
  }
}

interface GroupProps {
  children?: React.ReactNode,
}

/** A semantic grouping of related Toolbar constructs. */
export class ToolbarGroup extends Component<GroupProps> {
  static displayName = 'Toolbar.Group'

  override get classNames(): Set<string> {
    return super.classNames.add('group')
  }

  override get attributes() {
    const attributes = { ...super.attributes } as Record<string, unknown>
    return {
      ...attributes,
      role: attributes.role ?? 'group',
    }
  }
}

interface Props extends IOverflow {
  /** The Toolbar constructs: Buttons, groups, OptionGroups, DropdownMenus, dividers, etc. */
  children?: React.ReactNode,
}

/**
 * A compositional toolbar for arranging Basis primitives such as Buttons,
 * OptionGroups, DropdownMenus, and dividers.
 *
 * By default, constructs that do not fit the available width move into a
 * dynamic `…` flyout on the right, preserving the same constructs inside the
 * flyout. Pass `wrap` (or `overflow="wrap"`) to wrap overflow onto additional
 * lines instead.
 */
export class Toolbar extends Component<Props, HTMLDivElement> {
  static displayName = 'Toolbar'
  static Divider = ToolbarDivider
  static Group = ToolbarGroup
  static Overflow = OverflowMode

  static get mixins(): Set<Mixin> {
    return super.mixins.add(Overflow)
  }

  static get defaultProps() {
    return {
      ...super.defaultProps,
      children: null,
    }
  }

  override get attributes() {
    return {
      ...super.attributes,
      'aria-orientation': 'horizontal',
      'role': (super.attributes as Record<string, unknown>).role ?? 'toolbar',
    }
  }

  /**
   * Identify Toolbar dividers so the Overflow mixin can trim separators at
   * the overflow boundary and inside the flyout.
   * @param node - A direct Toolbar child.
   * @returns Whether the child is a Toolbar divider.
   */
  isOverflowSeparator(node: React.ReactElement): boolean {
    return node.type === ToolbarDivider
  }
}
