import { mergeRegister } from '@lexical/utils'
import type { LexicalEditor } from 'lexical'
import { COMMAND_PRIORITY_CRITICAL, KEY_ARROW_DOWN_COMMAND, KEY_ARROW_LEFT_COMMAND, KEY_ARROW_RIGHT_COMMAND, KEY_ARROW_UP_COMMAND, KEY_BACKSPACE_COMMAND, KEY_DOWN_COMMAND, KEY_ENTER_COMMAND, KEY_TAB_COMMAND } from 'lexical'
import { $applyTableArrow } from './applyTableArrow'
import { $applyTableBackspace } from './applyTableBackspace'
import { $applyTableEnter } from './applyTableEnter'
import { $applyTableTab } from './applyTableTab'
import { $deleteTableColumnAtCaret, DELETE_TABLE_COLUMN_COMMAND } from './deleteTableColumnAtCaret'
import { $deleteTableRowAtCaret, DELETE_TABLE_ROW_COMMAND } from './deleteTableRowAtCaret'
import { $insertTableColumnBeside, INSERT_TABLE_COLUMN_COMMAND } from './insertTableColumnBeside'
import { $insertTableRowBeside, INSERT_TABLE_ROW_COMMAND } from './insertTableRowBeside'
import { $tableCellFromSelection } from './tableCellFromSelection'

/**
 * @param event - Keydown from the active Lexical editor.
 * @returns Insert side, or `null` when this is not a table insert shortcut.
 */
export function tableInsertFromShortcut(event: KeyboardEvent): 'above' | 'below' | 'left' | 'right' | null {
  if (!(event.metaKey || event.ctrlKey) || !event.shiftKey || event.altKey) return null
  if (event.key === 'ArrowDown') return 'below'
  if (event.key === 'ArrowLeft') return 'left'
  if (event.key === 'ArrowRight') return 'right'
  if (event.key === 'ArrowUp') return 'above'
  return null
}

/**
 * Table Enter/Tab/Backspace, arrow navigation, insert/delete commands, and
 * Cmd/Ctrl+Shift+Arrow insert shortcuts.
 * @param editor - Document editor.
 * @returns Unsubscribe.
 */
export function registerTableKeyboard(editor: LexicalEditor): () => void {
  return mergeRegister(
    editor.registerCommand(DELETE_TABLE_COLUMN_COMMAND, () => (
      $deleteTableColumnAtCaret()
    ), COMMAND_PRIORITY_CRITICAL),
    editor.registerCommand(DELETE_TABLE_ROW_COMMAND, () => (
      $deleteTableRowAtCaret()
    ), COMMAND_PRIORITY_CRITICAL),
    editor.registerCommand(INSERT_TABLE_COLUMN_COMMAND, side => (
      $insertTableColumnBeside(side)
    ), COMMAND_PRIORITY_CRITICAL),
    editor.registerCommand(INSERT_TABLE_ROW_COMMAND, side => (
      $insertTableRowBeside(side)
    ), COMMAND_PRIORITY_CRITICAL),
    editor.registerCommand(KEY_BACKSPACE_COMMAND, event => {
      if (!$applyTableBackspace()) return false
      event?.preventDefault()
      return true
    }, COMMAND_PRIORITY_CRITICAL),
    editor.registerCommand(KEY_DOWN_COMMAND, event => {
      if (!$tableCellFromSelection()) return false
      const shortcut = tableInsertFromShortcut(event)
      if (!shortcut) return false
      event.preventDefault()
      if (shortcut === 'above' || shortcut === 'below') return $insertTableRowBeside(shortcut)
      return $insertTableColumnBeside(shortcut)
    }, COMMAND_PRIORITY_CRITICAL),
    editor.registerCommand(KEY_ARROW_DOWN_COMMAND, event => (
      $handleTableArrow(event, 'down')
    ), COMMAND_PRIORITY_CRITICAL),
    editor.registerCommand(KEY_ARROW_LEFT_COMMAND, event => (
      $handleTableArrow(event, 'left')
    ), COMMAND_PRIORITY_CRITICAL),
    editor.registerCommand(KEY_ARROW_RIGHT_COMMAND, event => (
      $handleTableArrow(event, 'right')
    ), COMMAND_PRIORITY_CRITICAL),
    editor.registerCommand(KEY_ARROW_UP_COMMAND, event => (
      $handleTableArrow(event, 'up')
    ), COMMAND_PRIORITY_CRITICAL),
    editor.registerCommand(KEY_ENTER_COMMAND, event => {
      if (event?.shiftKey) return false
      if (!$tableCellFromSelection()) return false
      if (!$applyTableEnter()) return false
      event?.preventDefault()
      return true
    }, COMMAND_PRIORITY_CRITICAL),
    editor.registerCommand(KEY_TAB_COMMAND, event => {
      if (!$tableCellFromSelection()) return false
      if (!$applyTableTab(Boolean(event?.shiftKey))) return false
      event?.preventDefault()
      return true
    }, COMMAND_PRIORITY_CRITICAL),
  )
}

/**
 * @param event - Arrow keydown.
 * @param direction - Arrow direction.
 * @returns True when the arrow was handled.
 */
function $handleTableArrow(
  event: KeyboardEvent,
  direction: 'down' | 'left' | 'right' | 'up',
): boolean {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return false
  if (!$applyTableArrow(direction)) return false
  event.preventDefault()
  return true
}
