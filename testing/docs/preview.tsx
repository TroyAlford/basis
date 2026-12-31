import { Link, Router } from 'basis/react'
import { createRoot } from 'react-dom/client'
import Guide from './guide.mdx'

// eslint-disable-next-line @basis/no-alternative-test-renderer -- Native browser application entry.
createRoot(document.getElementById('root')).render(
  <Router>
    <Router.Route template="/preview-fixture"><Link to="/published">Read guide</Link></Router.Route>
    <Router.Route template="/published"><Guide /></Router.Route>
    <Router.Route template="*"><Router.Redirect to="/preview-fixture" /></Router.Route>
  </Router>,
)
