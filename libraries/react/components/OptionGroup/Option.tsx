import * as React from 'react'
import { Editor } from '../Editor/Editor'

enum OptionType {
  Checkbox = 'checkbox',
  Radio = 'radio',
}

interface Props<T> {
  children?: React.ReactNode,
  data: T,
  disabled?: boolean,
  index?: number,
  readOnly?: boolean,
  type?: OptionType,
}

/**
 * Individual option component for use within an OptionGroup.
 * Extends the Editor base class to provide boolean state management.
 */
export class Option<T> extends Editor<boolean, HTMLLabelElement, Props<T>> {
  static displayName = 'OptionGroup.Option'
  static Type = OptionType

  static defaultProps = {
    ...super.defaultProps,
    readOnly: false,
  }

  override get tag(): 'label' { return 'label' }

  override get attributes() {
    const disabled = Boolean(this.props.disabled || this.props.readOnly)
    return {
      ...super.attributes,
      'aria-disabled': disabled ? 'true' : undefined,
      'data-disabled': disabled || undefined,
    }
  }

  /**
   * Handles the change event from the input element.
   * @param event The change event.
   */
  private handleInputChange = (event: React.ChangeEvent<HTMLInputElement>): void => {
    this.handleChange(event.target.checked)
  }

  override content(): React.ReactNode {
    const { children, data, disabled, index, type } = this.props
    const selected = this.current ?? false

    return super.content(
      <>
        <input
          checked={selected}
          disabled={disabled || this.props.readOnly}
          name={String(index)}
          type={type}
          value={String(data)}
          onChange={this.handleInputChange}
        />
        {children}
      </>,
    )
  }
}
