/** Match a reply to a Muse notice using the authenticated Feishu account and its accepted group message. */
import { createHash } from 'node:crypto'
import { lstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { writePrivateImJson } from './muse-im-team.mjs'

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const groupId = id => typeof id === 'string' && /^oc_[A-Za-z0-9_-]+$/u.test(id)
const identifier = id => typeof id === 'string' && id.length > 0 && id.length <= 512 && !/[\p{C}\p{Z}]/u.test(id)
const marker = /^(group:oc_[A-Za-z0-9_-]+):muse-notice:([A-Za-z0-9_-]+)$/u

/** Return the native group that owns a per-notice Session binding, or undefined for ordinary chat keys. */
export const noticeGroup = key => typeof key === 'string' ? marker.exec(key)?.[1] : undefined

/** Read the Session from an internal conversation key issued for an authenticated notice receipt. */
export function noticeSession(key) {
  const encoded = typeof key === 'string' ? marker.exec(key)?.[2] : undefined
  return encoded === undefined ? undefined : Buffer.from(encoded, 'base64url').toString('utf8')
}

/**
 * Use a private receipt file per bot and authenticated account. Chat IDs and message IDs originate only from checked sends.
 * @param {object} config The Host's private state directory and bounded retention options.
 * @returns {object} Outbound delivery and inbound per-bot lookups, sharing the same restart-safe receipts.
 */
export function createMuseNoticeReplies(config) {
  const standaloneAccounts = new Map()
  const fileFor = (bot, fingerprint) => join(config.dshHome, 'integrations', 'muse-notices', hash([bot, fingerprint]) + '.json')
  const read = file => {
    try {
      if (!lstatSync(file).isFile()) throw new Error('Muse notice receipts must be a regular file')
      const data = JSON.parse(readFileSync(file, 'utf8'))
      if (data.version !== 1 || !Array.isArray(data.receipts) || data.receipts.length > config.inboundClaimMaxEntries
        || data.receipts.some(row => !identifier(row?.messageId) || !groupId(row.chatId) || !identifier(row.sessionId)
          || !Number.isSafeInteger(row.at) || row.at < 0)) throw new Error('Invalid Muse notice receipts')
      return data.receipts.filter(row => Date.now() - row.at < config.inboundClaimRetentionMs)
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
      return []
    }
  }
  return {
    async send(service, bot, targetId, text, { sessionId, ...options }) {
      const { channel, targets } = await service.listTargets(bot)
      const target = targets.find(item => item.targetId === targetId)
      if (channel !== 'feishu' || target?.kind !== 'group' || !identifier(sessionId) || !standaloneAccounts.has(bot)) {
        return { ...await service.send(bot, targetId, text, options), replyRouting: 'one-way' }
      }
      const account = await service.describeBot(bot)
      const fingerprint = account.account.fingerprint
      if (standaloneAccounts.get(bot) !== fingerprint) throw new Error('Feishu account changed before notice delivery')
      const route = Object.fromEntries(Object.keys(target.route).sort().map(key => [key, target.route[key]]))
      const notice = text + '\n\n回复此制作会话时，请引用本条通知并 @ 机器人。也可在 Muse 原会话中回复。'
      options.signal?.throwIfAborted()
      let result
      try {
        result = await service.sendChecked(bot, targetId, notice, { ...options, receipt: true,
          expectedFingerprint: fingerprint, expectedTargetDigest: hash({ kind: target.kind, route }) })
      } catch (error) {
        // The public IM service can also return these codes after an SDK request has reached Feishu.
        if (['delivery-failed', 'cancelled'].includes(error.code)) {
          throw Object.assign(new Error('Feishu notice acceptance is unknown', { cause: error }), { code: 'send-result-unknown' })
        }
        throw error
      }
      // A confirmed external send must never be repeated if the local receipt cannot be saved.
      try {
        const { messageId, conversationId: chatId } = result.receipt
        if (!identifier(messageId) || !groupId(chatId) || chatId !== route.chatId) throw new Error('Invalid accepted group receipt')
        const file = fileFor(bot, fingerprint)
        const receipts = read(file)
        const prior = receipts.find(row => row.messageId === messageId)
        if (prior ? prior.chatId !== chatId || prior.sessionId !== sessionId : receipts.length >= config.inboundClaimMaxEntries) {
          throw new Error('Muse notice receipt cannot be associated with this Session')
        }
        if (!prior) writePrivateImJson(file, { version: 1, receipts: [...receipts, { messageId, chatId, sessionId, at: Date.now() }] })
      } catch (error) {
        // Delivery is already confirmed. A full or unreadable local receipt store cannot authorize a resend.
        return { sent: true, replyRouting: 'unavailable' }
      }
      return { sent: true, replyRouting: 'quoted' }
    },
    forBot(bot, { domain, appId, botOpenId, consumerMode }) {
      const fingerprint = hash({ provider: 'feishu', domain, appId, botOpenId })
      if (botOpenId && consumerMode !== 'external-consumer') standaloneAccounts.set(bot, fingerprint)
      else standaloneAccounts.delete(bot)
      const file = fileFor(bot, fingerprint)
      return event => {
        const message = event?.message
        if (!botOpenId || message?.chat_type !== 'group' || !groupId(message.chat_id) || !identifier(message.parent_id)) return
        const receipt = read(file).find(row => row.chatId === message.chat_id && row.messageId === message.parent_id)
        if (receipt) return { sessionId: receipt.sessionId,
          key: `group:${message.chat_id}:muse-notice:${Buffer.from(receipt.sessionId).toString('base64url')}` }
      }
    },
  }
}
