/** Shared profile and informational memberships for both account usage protocols. */

import type { ReactNode } from 'react'
import { IconChevronDownOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import type { MuseAccountFullDetails, MuseAccountProfile, MuseAccountRelayDetails, MuseAccountStatus } from '@deepseek-ai/dsh-muse-account/types'
import type { MuseAccountSectionProps } from './MuseAccountSection.tsx'
import type { AccountCredit } from './account-credit.ts'
import { CreditAvatar } from './CreditAvatar.tsx'
import { MuseAccountBalance } from './MuseAccountBalance.tsx'
import css from './MuseAccountDetails.module.css'
import { MuseAccountOrganization } from './MuseAccountOrganization.tsx'

interface SummaryProps extends Pick<MuseAccountSectionProps, 't'> {
  readonly account: Extract<MuseAccountStatus, { state: 'signed-in' }>
  readonly credit?: AccountCredit | undefined
}

interface ProfileSectionsProps extends Pick<MuseAccountSectionProps, 't'> {
  readonly account: MuseAccountFullDetails['account'] | MuseAccountRelayDetails['account']
  readonly groups: MuseAccountFullDetails['groups'] | undefined
  readonly organization?: MuseAccountProfile['organization'] | undefined
}

/**
 * Show verified personal credit independently of profile and usage requests.
 * @param props - The signed-in identity, its verified credit and localized labels.
 * @returns The account heading and balance in Settings.
 */
export function MuseAccountSummary({ t, account, credit }: SummaryProps): ReactNode {
  return <div className={css.summary} data-muse-account-summary>
    <div className={css.identity}>
      <CreditAvatar credit={credit} size={40} />
      <div className={css.owner}>
        <p className={css.name}>{t('accountNamed', { username: account.username })}</p>
        <div className={css.metadata}>
          <span>{t('verified')}</span>
          {account.workspaceLabel === undefined ? null : <span>{t('workspaceNamed', { workspace: account.workspaceLabel })}</span>}
        </div>
      </div>
    </div>
    <MuseAccountBalance t={t} credit={credit} />
  </div>
}

/**
 * Label a native disclosure without duplicating its open state in React.
 * @param props - Localized section title.
 * @returns A keyboard-operable summary with the same indicator as the account actions.
 */
export function AccountFoldSummary({ title }: { readonly title: string }): ReactNode {
  return <summary><h4 className={css.heading}>{title}<IconChevronDownOutlineRegular size={14} /></h4></summary>
}

function timestamp(value: string | null, unknown: string): string {
  return value === null ? unknown : new Date(value).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })
}

/**
 * Keep a missing profile distinct from confirmed empty membership.
 * @param props - Verified identity, optional profile fields, Muse groups, directory membership and localized labels.
 * @returns Independent account and team disclosures for either usage protocol.
 */
export function MuseAccountProfileSections({ t, account, groups, organization }: ProfileSectionsProps): ReactNode {
  const unknown = t('notReported')
  const profile = 'feishuIdentities' in account ? account : undefined
  return <>
    <details className={css.fold}>
      <AccountFoldSummary title={t('profileTitle')} />
      <section className={css.body} aria-label={t('profileTitle')}>
        <dl className={css.profile}>
          <div><dt>{t('accountId')}</dt><dd>{account.id}</dd></div>
          {profile === undefined ? null : <>
            <div><dt>{t('accountName')}</dt><dd>{profile.username}</dd></div>
            <div><dt>{t('createdAt')}</dt><dd>{timestamp(profile.createdAt, unknown)}</dd></div>
            <div><dt>{t('lastLoginAt')}</dt><dd>{timestamp(profile.lastLoginAt, unknown)}</dd></div>
            <div><dt>{t('lastActivityAt')}</dt><dd>{timestamp(profile.lastActivityAt, unknown)}</dd></div>
          </>}
        </dl>
        {profile === undefined ? <p className={css.note}>{t('profileNotProvided')}</p> : null}
      </section>
    </details>
    <details className={css.fold}>
      <AccountFoldSummary title={t('teamTitle')} />
      <section className={css.body} aria-label={t('teamTitle')}>
        {profile === undefined ? null : <FeishuIdentities account={profile} t={t} organization={organization} />}
        {organization !== undefined ? <MuseAccountOrganization t={t} organization={organization} /> : profile === undefined ? <>
          <h5 className={css.heading}>{t('feishuDepartments')}</h5>
          <p className={css.note}>{t('departmentsNotProvided')}</p>
        </> : null}
        <section className={css.group} aria-label={t('groupsTitle')}>
          <h5 className={css.heading}>{t('groupsTitle')}</h5>
          {groups === undefined ? <p className={css.note}>{t('groupsNotProvided')}</p> : <>
            <p className={css.note}>{t('groupsDescription')}</p>
            {groups.length === 0 ? <p className={css.note}>{t('noGroups')}</p>
              : <ul className={css.list}>{groups.map(group => <li key={group.id}>
                <span>{group.name}</span>
                {group.description ? <span className={css.note}>{group.description}</span> : null}
              </li>)}</ul>}
          </>}
        </section>
      </section>
    </details>
  </>
}

function FeishuIdentities({ t, account, organization }: Pick<ProfileSectionsProps, 't' | 'organization'> & Pick<MuseAccountProfile, 'account'>): ReactNode {
  const unknown = t('notReported')
  return <>
    <h5 className={css.heading}>{t('feishuIdentities')}</h5>
    {account.feishuIdentities.length === 0 ? <p className={css.note}>{t('noFeishuIdentity')}</p>
      : <ul className={css.list}>{account.feishuIdentities.map(identity => <li key={`${identity.name}:${identity.boundAt}`}>
        <span>{identity.name}</span>
        <span className={css.note}>{t('feishuOrganization', { organization: identity.tenantKey ?? unknown })}</span>
        <span className={css.note}>{t('feishuBoundAt', { date: timestamp(identity.boundAt, unknown) })}</span>
        <span className={css.note}>{t('feishuLastLogin', { date: timestamp(identity.lastLoginAt, unknown) })}</span>
        {organization !== undefined ? null : identity.organization === undefined
          ? <span className={css.note}>{t('feishuDepartmentsRelogin')}</span>
          : <>
            <span className={css.note}>{t('feishuDepartmentsUpdated', { date: timestamp(identity.organization.syncedAt, unknown) })}</span>
            {identity.organization.status === 'permission-required' ? <span className={css.note}>{t('feishuDepartmentsPermission')}</span>
              : identity.organization.status === 'unavailable' ? <span className={css.note}>{t('feishuDepartmentsUnavailable')}</span>
                : identity.organization.departments.length === 0 ? <span className={css.note}>{t('feishuDepartmentsEmpty')}</span>
                  : <ul className={css.list} aria-label={t('feishuDepartments')}>
                    {identity.organization.departments.map(department => <li key={department.id}>
                      {department.path || department.name}
                    </li>)}
                  </ul>}
          </>}
      </li>)}</ul>}
  </>
}
