import { indentation } from './indentation'
import { noAvoidableNesting } from './noAvoidableNesting'
import { noStateClasses } from './noStateClasses'

/** Every Basis-owned Stylelint plugin, one per custom rule. */
export const basisPlugins = [noAvoidableNesting, noStateClasses, indentation]
