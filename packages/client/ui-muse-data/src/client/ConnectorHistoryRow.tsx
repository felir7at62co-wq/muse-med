/** Read-only display of connector calls in saved conversations. */
import { DisclosureRow, IconLinkOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { ToolCallViewProps } from '@deepseek-ai/dsh-client-ui-tool/client'

/**
 * Keep the original token out of the generic argument preview, even before sign-in.
 * @param props - The tool phase and localized label. Historical arguments and results remain private.
 * @returns A native summary with no form, disclosure or credentials.
 */
export function ConnectorHistoryRow({ t, phase }: ToolCallViewProps & PropsLocale<'museData'>) {
  return <DisclosureRow title={t('connectorRow')} icon={<IconLinkOutlineRegular size={14} />}
    running={phase !== 'result'} expandable={false} open={false} onToggle={() => {}} />
}
