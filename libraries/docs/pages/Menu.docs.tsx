import { AnchorPoint, Button, Menu, PopupMenu } from 'basis/react'
import * as React from 'react'
import { Code } from '../components/Code'
import { DocumentationPage } from '../components/DocumentationPage'

interface State {
  disabled: boolean,
  orientation: Menu['props']['orientation'],
  popupAnchorPoint: AnchorPoint,
  popupOpen: boolean,
}

export class MenuDocs extends DocumentationPage<State> {
  static override readonly heading = 'Menu'
  static override readonly introduction = (
    <p>Menu is a foundational component that provides menu structure and keyboard navigation. It's designed to be used either as a standalone inline menu or as the foundation for more complex components like DropdownMenu. PopupMenu extends Menu with the Popup mixin and renders a single list with both menu and popup-menu classes.</p>
  )

  static override defaultProps = {
    ...DocumentationPage.defaultProps,
    initialValue: {
      disabled: false,
      orientation: Menu.Orientation.Vertical,
      popupAnchorPoint: AnchorPoint.BottomStart,
      popupOpen: false,
    },
  }

  private popupAnchor = React.createRef<HTMLButtonElement>()
  private popupMenu = React.createRef<PopupMenu>()

  private handlePopupToggle = async (): Promise<void> => {
    const open = !this.current.popupOpen
    await this.handleField(open, 'popupOpen')
    if (open) {
      this.popupMenu.current?.focusFirstItem()
    } else {
      this.popupAnchor.current?.focus()
    }
  }

  private handlePopupClose = async (): Promise<void> => {
    await this.handleField(false, 'popupOpen')
    this.popupAnchor.current?.focus()
  }

  content() {
    return (
      <>
        <h1>{MenuDocs.heading}</h1>
        <section>
          {MenuDocs.introduction}
        </section>
        <section>
          <h2>Key Features</h2>
          <ul>
            <li><strong>Semantic Structure</strong>: Proper HTML semantics with <code>ul</code> and <code>li</code> elements</li>
            <li><strong>Keyboard Navigation</strong>: Full arrow key navigation between menu items</li>
            <li><strong>Orientation Support</strong>: Both vertical and horizontal menu layouts</li>
            <li><strong>Accessibility Built-in</strong>: Proper ARIA roles and keyboard event handling</li>
            <li><strong>Flexible Content</strong>: Menu items can contain any React content</li>
            <li><strong>Disabled State</strong>: Support for disabled menu items and entire menus</li>
          </ul>
        </section>
        <section>
          <h2>Interactive Demo</h2>
          <div style={{ display: 'grid', gap: '2rem', gridTemplateColumns: '300px 1fr' }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
              <div>
                <h4>Orientation</h4>
                <select
                  defaultValue={Menu.Orientation.Vertical}
                  style={{ padding: '0.5rem', width: '100%' }}
                  onChange={e => void this.handleField(
                    e.target.value as Menu['props']['orientation'],
                    'orientation',
                  )}
                >
                  <option value={Menu.Orientation.Vertical}>Vertical (default)</option>
                  <option value={Menu.Orientation.Horizontal}>Horizontal</option>
                </select>
              </div>
              <div>
                <h4>Disabled State</h4>
                <label style={{ alignItems: 'center', display: 'flex', gap: '0.5rem' }}>
                  <input
                    checked={this.current.disabled}
                    type="checkbox"
                    onChange={e => void this.handleField(e.target.checked, 'disabled')}
                  /> Disable Menu
                </label>
              </div>
            </div>
            {/* Demo Area */}
            <div style={{ border: '1px solid var(--basis-color-border-subtle)', borderRadius: '4px', padding: '2rem' }}>
              <div style={{ display: 'flex', gap: '2rem', justifyContent: 'center' }}>
                <div>
                  <Menu
                    disabled={this.current.disabled}
                    orientation={this.current.orientation}
                  >
                    <Menu.Item>Profile</Menu.Item>
                    <Menu.Item>Settings</Menu.Item>
                    <Menu.Divider />
                    <Menu.Item>Help</Menu.Item>
                  </Menu>
                </div>
              </div>
            </div>
          </div>
        </section>
        <section>
          <h2>Usage Examples</h2>
          <h3>Basic Vertical Menu</h3>
          {Code.format(`
            <Menu>
              <Menu.Item onActivate={handleProfile}>
                View Profile
              </Menu.Item>
              <Menu.Item onActivate={handleSettings}>
                Settings
              </Menu.Item>
              <Menu.Item onActivate={handleLogout}>
                Logout
              </Menu.Item>
            </Menu>
          `)}
          <h3>Horizontal Navigation Menu</h3>
          {Code.format(`
            import { Router } from 'basis/react'

            <Menu orientation={Menu.Orientation.Horizontal}>
              <Menu.Item onActivate={() => Router.navigate('/')}>
                Home
              </Menu.Item>
              <Menu.Item onActivate={() => Router.navigate('/about')}>
                About
              </Menu.Item>
              <Menu.Item onActivate={() => Router.navigate('/contact')}>
                Contact
              </Menu.Item>
            </Menu>
          `)}
          <h3>With Dividers and Disabled Items</h3>
          {Code.format(`
            <Menu>
              <Menu.Item onActivate={handleEdit}>
                Edit
              </Menu.Item>
              <Menu.Item onActivate={handleCopy}>
                Copy
              </Menu.Item>
              <Menu.Divider />
              <Menu.Item disabled onActivate={handleDelete}>
                Delete (Disabled)
              </Menu.Item>
            </Menu>
          `)}
        </section>
        <section>
          <h2>Key Props</h2>
          <p>Menu is designed to be simple and focused. The <code>orientation</code> prop controls whether items are laid out vertically or horizontally, while <code>disabled</code> allows you to disable the entire menu and all its items.</p>
          <p>Menu items are created using the static <code>Menu.Item</code> component, which provides proper semantic markup and keyboard event handling for each individual option.</p>
        </section>
        <section>
          <h2>Menu Items and Structure</h2>
          <h3>Item Component</h3>
          <p><code>Menu.Item</code> renders individual menu options with proper semantic markup:</p>
          {Code.format(`
            <Menu.Item onActivate={handleAction}>
              Menu Item Text
            </Menu.Item>
          `)}
          <p>Each item supports an <code>onActivate</code> callback that fires when the item is clicked or activated via keyboard (Enter/Space).</p>
          <h3>Divider Component</h3>
          <p><code>Menu.Divider</code> creates visual separation between groups of menu items:</p>
          {Code.format(`
            <Menu.Item>First Group</Menu.Item>
            <Menu.Divider />
            <Menu.Item>Second Group</Menu.Item>
          `)}
          <h3>Disabled State</h3>
          <p>Individual menu items can be disabled:</p>
          {Code.format(`
            <Menu.Item disabled onActivate={handleAction}>
              Disabled Action
            </Menu.Item>
          `)}
        </section>
        <section>
          <h2>Keyboard Navigation</h2>
          <p>Menu provides comprehensive keyboard accessibility:</p>
          <ul>
            <li><strong>Arrow Keys</strong>: Navigate between menu items based on orientation</li>
            <li><strong>Enter/Space</strong>: Activates the focused menu item</li>
            <li><strong>Tab</strong>: Moves focus to the next focusable element</li>
            <li><strong>Focus Management</strong>: Proper focus handling for disabled items</li>
          </ul>
          <h3>Orientation-Specific Navigation</h3>
          <p>Navigation adapts to the menu orientation:</p>
          <ul>
            <li><strong>Vertical</strong>: Up/Down arrows navigate between items</li>
            <li><strong>Horizontal</strong>: Left/Right arrows navigate between items</li>
          </ul>
        </section>
        <section>
          <h2>Semantic HTML</h2>
          <p>Menu renders with proper semantic HTML structure:</p>
          {Code.format(`
            <ul role="menu" data-orientation="vertical">
              <li role="menuitem" tabIndex="0">Menu Item 1</li>
              <li role="menuitem" tabIndex="0">Menu Item 2</li>
              <hr role="separator" />
              <li role="menuitem" tabIndex="0">Menu Item 3</li>
            </ul>
          `)}
          <p>This semantic structure ensures proper accessibility and allows screen readers to understand the menu hierarchy and navigation.</p>
        </section>
        <section>
          <h2>PopupMenu</h2>
          <p>PopupMenu extends Menu and applies the Popup mixin to the same list. It keeps Menu's semantic <code>ul</code>/<code>li</code> structure, item activation, dividers, keyboard navigation, and <code>role="menu"</code> while positioning the list as a popup. It carries both <code>menu</code> and <code>popup-menu</code> classes so Menu behavior and popup surface styling apply together.</p>
          <p>PopupMenu is a positioned list, not a complete dropdown interaction: it does not create a trigger button, manage open state, or dismiss on outside clicks or Escape. Use DropdownMenu when you want those interactions built in, or control mounting and visibility yourself when anchoring a menu to a custom element. PopupMenu is also the menu layer used by AutoComplete and DropdownMenu.</p>
          <h3>Props</h3>
          <p>PopupMenu accepts all Menu props—<code>children</code>, <code>disabled</code>, <code>orientation</code>, <code>readOnly</code>, <code>onEscape</code>, <code>onKeyDown</code>, and the Popup mixin props:</p>
          <ul>
            <li><strong><code>anchorPoint</code></strong>: Floating UI placement relative to the anchor; defaults to <code>AnchorPoint.Top</code>.</li>
            <li><strong><code>anchorTo</code></strong>: Element or ref to position against; when omitted, the parent element is the anchor.</li>
            <li><strong><code>arrow</code></strong>: Shows a pointer toward the anchor; defaults to <code>false</code>.</li>
            <li><strong><code>boundary</code></strong>: Element, ref, or CSS selector that clips flip/shift positioning, intersected with the viewport.</li>
            <li><strong><code>constrainHeight</code></strong>: Bounds the popup to available viewport height so long menus scroll.</li>
            <li><strong><code>offset</code></strong>: Distance from the anchor in pixels; defaults to <code>0</code>.</li>
            <li><strong><code>sameWidth</code></strong>: Matches the popup width to the anchor width.</li>
            <li><strong><code>visible</code></strong>: Visibility marker, <code>'auto'</code> by default, or <code>true</code>/<code>false</code>; exposed as <code>data-visible</code>.</li>
          </ul>
          <h3>Interactive Demo</h3>
          <p>The demo below shows the custom-trigger wiring: opening focuses the first menu item, arrow keys navigate and wrap inside the list, and Escape closes the popup and returns focus to the anchor button.</p>
          <div style={{ display: 'grid', gap: '2rem', gridTemplateColumns: '300px 1fr' }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
              <div>
                <h4>Anchor Point</h4>
                <select
                  style={{ padding: '0.5rem', width: '100%' }}
                  value={this.current.popupAnchorPoint}
                  onChange={e => void this.handleField(e.target.value as AnchorPoint, 'popupAnchorPoint')}
                >
                  <option value={AnchorPoint.Top}>Top</option>
                  <option value={AnchorPoint.TopStart}>Top Start</option>
                  <option value={AnchorPoint.TopEnd}>Top End</option>
                  <option value={AnchorPoint.Bottom}>Bottom</option>
                  <option value={AnchorPoint.BottomStart}>Bottom Start</option>
                  <option value={AnchorPoint.BottomEnd}>Bottom End</option>
                  <option value={AnchorPoint.Left}>Left</option>
                  <option value={AnchorPoint.LeftStart}>Left Start</option>
                  <option value={AnchorPoint.LeftEnd}>Left End</option>
                  <option value={AnchorPoint.Right}>Right</option>
                  <option value={AnchorPoint.RightStart}>Right Start</option>
                  <option value={AnchorPoint.RightEnd}>Right End</option>
                </select>
              </div>
              <div>
                <Button onActivate={() => void this.handlePopupToggle()}>{this.current.popupOpen ? 'Close' : 'Open'} PopupMenu</Button>
              </div>
            </div>
            <div
              data-popup-menu-demo
              style={{
                alignItems: 'center',
                border: '1px solid var(--basis-color-border-subtle)',
                borderRadius: '4px',
                display: 'flex',
                justifyContent: 'center',
                minHeight: '12rem',
                padding: '2rem',
              }}
            >
              <Button data-popup-trigger nodeRef={this.popupAnchor} onActivate={() => void this.handlePopupToggle()}>Anchor Button</Button>
              {this.current.popupOpen && (
                <PopupMenu
                  ref={this.popupMenu}
                  anchorPoint={this.current.popupAnchorPoint}
                  anchorTo={this.popupAnchor}
                  visible={true}
                  onEscape={() => void this.handlePopupClose()}
                >
                  <Menu.Item onActivate={() => void this.handlePopupClose()}>View Profile</Menu.Item>
                  <Menu.Item onActivate={() => void this.handlePopupClose()}>Settings</Menu.Item>
                  <Menu.Divider />
                  <Menu.Item onActivate={() => void this.handlePopupClose()}>Logout</Menu.Item>
                </PopupMenu>
              )}
            </div>
          </div>
          <h3>Anchored PopupMenu</h3>
          {Code.format(`
            import { AnchorPoint, Button, Menu, PopupMenu } from 'basis/react'

            const anchorRef = React.createRef<HTMLButtonElement>()

            <Button nodeRef={anchorRef} onActivate={toggleMenu}>Actions</Button>
            {open && (
              <PopupMenu
                anchorPoint={AnchorPoint.BottomStart}
                anchorTo={anchorRef}
                visible={true}
              >
                <Menu.Item onActivate={edit}>Edit</Menu.Item>
                <Menu.Divider />
                <Menu.Item onActivate={remove}>Delete</Menu.Item>
              </PopupMenu>
            )}
          `)}
          <h3>Parent-Anchored PopupMenu</h3>
          <p>When <code>anchorTo</code> is omitted, PopupMenu positions against its parent element, which is useful for custom composite controls that already own their trigger layout:</p>
          {Code.format(`
            <div style={{ position: 'relative' }}>
              <Button onActivate={toggleMenu}>Actions</Button>
              {open && (
                <PopupMenu anchorPoint={AnchorPoint.BottomEnd} visible={true}>
                  <Menu.Item onActivate={edit}>Edit</Menu.Item>
                  <Menu.Item onActivate={remove}>Delete</Menu.Item>
                </PopupMenu>
              )}
            </div>
          `)}
        </section>
        <section>
          <h2>Integration with Other Components</h2>
          <p>Menu is designed to work seamlessly with other components:</p>
          <h3>DropdownMenu Integration</h3>
          <p>Menu serves as the foundation for DropdownMenu, providing the menu structure while DropdownMenu handles the popup behavior and positioning.</p>
          <h3>Custom Menu Systems</h3>
          <p>You can build custom menu systems by combining Menu with other components or implementing custom positioning and state management.</p>
        </section>

      </>
    )
  }
}
