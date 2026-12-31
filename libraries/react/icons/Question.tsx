import { IconBase } from './IconBase/IconBase'
import { Circle } from './parts/Circle'
import { Path } from './parts/Path'

/** An inline question mark for contextual assistance. */
export class Question extends IconBase {
  static displayName = 'QuestionIcon'

  renderContent = () => {
    const { filled } = this.props
    const question = (
      <>
        <Path d="M-25 -25 C-25 -61 27 -61 27 -25 C27 -5 0 -5 0 16" stroke={14} />
        <Circle fill position={[0, 44]} radius={8} stroke={0} />
      </>
    )
    const mask = this.mask('question', question)
    return (
      <>
        <defs>{mask}</defs>
        <Circle fill={filled} mask={filled ? mask.props.url : undefined} position={[0, 0]} radius={84} stroke={12} />
        {!filled && question}
      </>
    )
  }
}
