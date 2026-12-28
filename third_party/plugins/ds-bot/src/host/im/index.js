// IM: talk to Bots from chat apps. A connection is one IM bot account bound to a Bot;
// direct chats reach that Bot, platform group chats can be bound to a DS Bot group.
// The platform adapters (im/platforms/) own the wire; this module owns pairing,
// routing, cards and the send queues. Only the dsh holding the team lock connects.
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { appendFileSync } from 'node:fs'
import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import { replaceFile } from '../files.js'
import { viewCardText } from '../parts.js'
import { openSessions } from '../threads.js'
import { cleanIdleDays, IDLE_BOT_PASS_LIMIT, idleDaysOf, judge } from './idle-bots.js'
import { imPlatform, IM_PLATFORMS } from '../../shared/im-platforms.js'
import { isSilentTurnText, REPLY_KIND, SOURCE_KIND } from '../constants.js'
import { adapters } from './platforms/index.js'
import { sameImOrigin } from './origin.js'
import { connectDshImFeishu, feishuDshImConfig } from './platforms/feishu-dsh-im.js'
import { connectDshIm, consumable, dshImConfig, isDshImBotId } from './platforms/dsh-im.js'
import { createFeishuTurn } from './feishu-turn.js'
import { beginStatusReaction } from './status-reaction.js'
import { checkWorkFile, readWorkFile } from './work-files.js'
import { nameProblem } from '../../shared/mentions.js'
import { isJubianKeyName } from '../../shared/jubian-key.js'

// The desktop editor is the only place to enter the official key.
const CONNECTION_KEY_NAMES = { jubian: { zh: '剧变 API Key', 'zh-TW': '劇變 API Key', default: 'Jubian API key' } }

const RECONCILE_MS = 15_000
const WITHHELD_ORIGINS_MAX = 500
const LAUNCH_ORIGINS_MAX = 200
// Unused chat Bots are looked for this long after the host starts (the schedule service
// and the Session list are up by then) and then this often.
const IDLE_BOTS_FIRST_MS = 10 * 60_000
const IDLE_BOTS_EVERY_MS = 6 * 60 * 60_000
// How often Settings → IM re-reads the unlinked dsh-im accounts; describing a Feishu
// account asks Feishu, so it is not repeated on every reconcile.
const AVAILABLE_MS = 60_000
const RUNTIME_SAVE_MS = 400
const FORMLESS_CONTEXT_KINDS = new Set(['compact-checkpoint', 'cordis-host-runner', 'output-continuation', 'ptc-mode', 'working-directory', 'screenplay-project-read', 'jubian-video-selection'])
// A user-role source is model context when its producer declared a form other than `relay`
// (speakers declare none, or `relay`) or it is a known form-less producer; it never touches a chat's claim.
const isModelContext = source => (typeof source?.form === 'string' && source.form !== 'relay') || FORMLESS_CONTEXT_KINDS.has(source?.kind)
const RETRY_MS = 5_000
// A send that keeps failing is given up on, with a bounded backoff, so one broken
// message cannot hold every later message in the same chat forever (#1417).
const RETRY_MAX_MS = 30_000
const SEND_ATTEMPTS = 4
// The tool can report queued delivery before the send queue's own retries finish.
const FILE_WAIT_MS = 60_000
const TYPING_MS = 4_000
// The reaction a platform that can react (Feishu) shows on a message while its Bot works on it.
const WORKING_REACTION = 'OnIt'
// How often a connected platform's chat list is read again, so a group the bot joined
// without an event still gets registered.
const CHAT_SYNC_MS = 10 * 60_000
const NUMBERS = /^\s*\d+(\s+\d+)*\s*$/

const secretField = key => key.replace(/[A-Z]/g, char => `_${char}`).toUpperCase()

// Connections that take their messages from dsh-im (the IM plugin): the `dshIm` config
// map, the older Feishu-only `feishuDshIm` map, and links made in Settings → IM.
function dshImLinks(config) {
  const links = feishuDshImConfig(config.feishuDshIm)
  for (const [id, bot] of dshImConfig(config.dshIm)) {
    if ((links.has(id) && links.get(id) !== bot) || [...links].some(([other, taken]) => other !== id && taken === bot)) {
      throw new Error('Each dsh-im Bot needs a single Muse connection')
    }
    links.set(id, bot)
  }
  return links
}

export function install(rt) {
  const configLinks = dshImLinks(rt.config)
  let dshIm
  // The dsh-im bot a connection takes its messages from, or undefined for a built-in adapter.
  const linkOf = conn => configLinks.get(conn.id) ?? (isDshImBotId(conn.dshIm?.botId) ? conn.dshIm.botId : undefined)
  // A Feishu connection whose app DS Bot holds too keeps the Feishu bridge with cards,
  // progress, images and voice; every other link goes through the channel-neutral one.
  const richFeishu = conn => conn.platform === 'feishu' && linkOf(conn) !== undefined && typeof conn.settings?.appId === 'string' && conn.settings.appId !== ''
  const supportsButtons = conn => imPlatform(conn.platform)?.buttons === true && (linkOf(conn) === undefined || runners.get(conn.id)?.handle?.rich === true)
  const { ctx, state } = rt
  const imDir = join(rt.home, 'im')
  const langKey = () => {
    const label = String(rt.uiLanguage?.() ?? '')
    if (label.startsWith('Traditional Chinese')) return 'zh-TW'
    if (label.startsWith('Chinese')) return 'zh'
    if (label.startsWith('Japanese')) return 'ja'
    if (label.startsWith('Korean')) return 'ko'
    if (label.startsWith('Spanish')) return 'es'
    if (label.startsWith('French')) return 'fr'
    if (label.startsWith('German')) return 'de'
    return 'en'
  }
  // The key a connection's card asks for, as a chat app names it to the user.
  const connectionKeyName = (connection, lang) => {
    const names = CONNECTION_KEY_NAMES[connection] ?? { default: `${connection} API key` }
    return names[lang] ?? names.default
  }
  const text = (key, values = {}) => {
    const lang = langKey()
    const feishu = lang === 'zh' || lang === 'zh-TW'
      ? {
          feishuStarted: 'Muse 正在处理这条消息…',
          feishuWorking: `Muse 正在执行 · ${values.active} 步进行中 · ${values.completed} 步完成`,
          feishuDone: 'Muse 已完成',
          feishuStopped: 'Muse 已停止',
          feishuFailed: 'Muse 未能完成这次任务',
          feishuVoiceUnavailable: '这条语音未能转写，请改用文字发送。',
        }
      : {
          feishuStarted: 'Muse is working on your message…',
          feishuWorking: `Muse is working · ${values.active} running · ${values.completed} completed`,
          feishuDone: 'Muse finished',
          feishuStopped: 'Muse stopped',
          feishuFailed: 'Muse could not finish this task',
          feishuVoiceUnavailable: 'This voice message could not be transcribed. Please send it as text.',
        }
    if (Object.hasOwn(feishu, key)) return feishu[key]
    const table = {
      en: {
        requested: 'A connection request was sent to Muse; allow it in Settings → IM on the computer.',
        unbound: 'This IM bot is not bound to a Bot yet; pick one in Muse Settings → IM.',
        unboundGroup: 'This group is not bound yet; pick a group or a Bot for it in Muse Settings → IM.',
        newChat: 'Started a new conversation.',
        newBusy: 'Still working — wait for it to finish, or send /stop, then /new.',
        newGroup: 'This chat goes to a Bot group, which has no /new; start a new topic in Muse.',
        noCommands: 'Only people allowed to use commands can do that here.',
        roleGroup: `${values.platform} group`,
        roleDirect: `${values.platform} chat`,
        connected: `Connected — you can talk to ${values.target} now.`,
        stopped: 'Stopped.',
        idle: 'Nothing is running.',
        stale: 'This card was already answered.',
        noFile: 'This file cannot be sent here; send it on the computer.',
        unreadable: 'I cannot read this kind of message yet; send text, an image or a file.',
        greeting: `Hello, I am ${values.name}.`,
        question: `${values.bot} asks: `,
        approval: `${values.bot} asks for approval: `,
        secretAsk: `${values.bot} needs the key ${values.name} — fill it on the computer or the phone app.`,
        secretAskConnection: `${values.bot} needs the ${values.name}. Save it in Muse desktop under Settings → Jubian, then return to the card. Never send it in chat.`,
        viewShow: `${values.bot} shared a card — answer it on the computer or the phone app.`,
        answered: 'answered',
        numbers: 'reply with the number',
        numbersMulti: 'reply with the numbers, separated by spaces',
        allow: 'Allow once',
        reject: 'Reject',
      },
      zh: {
        requested: '已向 Muse 发出连接请求，请在电脑上的 Muse 设置 → IM 里允许。',
        unbound: '这个 IM 机器人还没绑定 Bot，请在 Muse 设置 → IM 里选一个。',
        unboundGroup: '这个群还没绑定，请在 Muse 设置 → IM 里给它选一个群或 Bot。',
        newChat: '已开始新对话。',
        newBusy: '还在处理上一件事，等它结束，或发 /stop 后再发 /new。',
        newGroup: '这个聊天连的是 Bot 群，不支持 /new；请在 Muse 里开新话题。',
        noCommands: '这里只有获准的人能用命令或批准操作。',
        roleGroup: `${values.platform}群聊`,
        roleDirect: `${values.platform}私聊`,
        connected: `已连接，现在可以和 ${values.target} 说话了。`,
        stopped: '已停下。',
        idle: '现在没有在做的活。',
        stale: '这张卡已经答过了。',
        noFile: '这个文件发不过去，请在电脑上发。',
        unreadable: '这种消息我还读不了，请发文字、图片或文件。',
        greeting: `你好，我是 ${values.name}。`,
        question: `${values.bot} 问你：`,
        approval: `${values.bot} 请你审批：`,
        secretAsk: `${values.bot} 要密钥 ${values.name}，请在电脑或手机 App 上填。`,
        secretAskConnection: `${values.bot} 需要${values.name}。请在电脑端 Muse 的「设置 → 剧变」保存，再回到卡片继续。请勿在聊天里发送密钥。`,
        viewShow: `${values.bot} 发了一个卡片，请在电脑或手机 App 上回复。`,
        answered: '已答',
        numbers: '回复编号',
        numbersMulti: '回复编号，多选用空格隔开',
        allow: '允许一次',
        reject: '拒绝',
      },
      'zh-TW': {
        requested: '已向 Muse 發出連線請求，請在電腦上的 Muse 設定 → IM 裡允許。',
        unbound: '這個 IM 機器人還沒綁定 Bot，請在 Muse 設定 → IM 裡選一個。',
        unboundGroup: '這個群還沒綁定，請在 Muse 設定 → IM 裡給它選一個群或 Bot。',
        newChat: '已開始新對話。',
        newBusy: '還在處理上一件事，等它結束，或發 /stop 後再發 /new。',
        newGroup: '這個聊天連的是 Bot 群，不支援 /new；請在 Muse 裡開新話題。',
        noCommands: '這裡只有獲准的人能用指令或批准操作。',
        roleGroup: `${values.platform}群聊`,
        roleDirect: `${values.platform}私聊`,
        connected: `已連線，現在可以和 ${values.target} 說話了。`,
        stopped: '已停下。',
        idle: '現在沒有在做的活。',
        stale: '這張卡已經答過了。',
        noFile: '這個檔案傳不過去，請在電腦上傳。',
        unreadable: '這種訊息我還讀不了，請傳文字、圖片或檔案。',
        greeting: `你好，我是 ${values.name}。`,
        question: `${values.bot} 問你：`,
        approval: `${values.bot} 請你審批：`,
        secretAsk: `${values.bot} 要金鑰 ${values.name}，請在電腦或手機 App 上填。`,
        secretAskConnection: `${values.bot} 需要${values.name}。請在電腦版 Muse 的「設定 → 劇變」儲存，再回到卡片繼續。請勿在聊天中傳送密鑰。`,
        viewShow: `${values.bot} 發了一個卡片，請在電腦或手機 App 上回覆。`,
        answered: '已答',
        numbers: '回覆編號',
        numbersMulti: '回覆編號，多選用空格隔開',
        allow: '允許一次',
        reject: '拒絕',
      },
      ja: {
        requested: 'Muse に接続リクエストを送信しました。PC の Muse 設定 → IM で許可してください。',
        unbound: 'この IM ボットはまだ Bot に紐付けられていません。Muse 設定 → IM で選択してください。',
        unboundGroup: 'このグループはまだ紐付けられていません。Muse 設定 → IM でグループまたは Bot を選択してください。',
        newChat: '新しい会話を始めました。',
        newBusy: 'まだ作業中です。終わるのを待つか、/stop を送ってから /new してください。',
        newGroup: 'このチャットは Bot グループにつながっているため /new は使えません。Muse で新しい話題を始めてください。',
        noCommands: 'ここでは許可された人だけがコマンドや承認を使えます。',
        roleGroup: `${values.platform}グループ`,
        roleDirect: `${values.platform}チャット`,
        connected: `接続しました。${values.target} と話せます。`,
        stopped: '停止しました。',
        idle: '実行中のタスクはありません。',
        stale: 'このカードは回答済みです。',
        noFile: 'このファイルはここでは送信できません。PC から送信してください。',
        unreadable: 'この種類のメッセージはまだ読めません。テキスト、画像、ファイルのいずれかを送ってください。',
        greeting: `こんにちは、${values.name} です。`,
        question: `${values.bot} からの質問：`,
        approval: `${values.bot} からの承認リクエスト：`,
        secretAsk: `${values.bot} がシークレット ${values.name} を必要としています。PC またはスマホアプリで入力してください。`,
        secretAskConnection: `${values.bot} が${values.name}を必要としています。PC の Muse の「設定 → Jubian」で保存し、カードに戻ってください。チャットには送らないでください。`,
        viewShow: `${values.bot} がカードを共有しました。PC またはスマホアプリで回答してください。`,
        answered: '回答済み',
        numbers: '番号を返信',
        numbersMulti: '番号をスペース区切りで返信',
        allow: '1回許可',
        reject: '拒否',
      },
      ko: {
        requested: 'Muse에 연결 요청을 보냈습니다. 컴퓨터의 Muse 설정 → IM에서 허용해 주세요.',
        unbound: '이 IM 봇은 아직 Bot에 연결되지 않았습니다. Muse 설정 → IM에서 선택해 주세요.',
        unboundGroup: '이 그룹은 아직 연결되지 않았습니다. Muse 설정 → IM에서 그룹이나 Bot을 선택해 주세요.',
        newChat: '새 대화를 시작했습니다.',
        newBusy: '아직 작업 중입니다. 끝날 때까지 기다리거나 /stop 을 보낸 뒤 /new 하세요.',
        newGroup: '이 채팅은 Bot 그룹에 연결되어 있어 /new 를 쓸 수 없습니다. Muse에서 새 주제를 시작하세요.',
        noCommands: '여기서는 허용된 사람만 명령과 승인을 쓸 수 있습니다.',
        roleGroup: `${values.platform} 그룹`,
        roleDirect: `${values.platform} 채팅`,
        connected: `연결되었습니다. 이제 ${values.target}와(과) 대화할 수 있습니다.`,
        stopped: '중지되었습니다.',
        idle: '진행 중인 작업이 없습니다.',
        stale: '이미 응답한 카드입니다.',
        noFile: '이 파일은 여기서 보낼 수 없습니다. 컴퓨터에서 보내 주세요.',
        unreadable: '이런 종류의 메시지는 아직 읽을 수 없습니다. 텍스트, 이미지 또는 파일을 보내 주세요.',
        greeting: `안녕하세요, ${values.name}입니다.`,
        question: `${values.bot}의 질문: `,
        approval: `${values.bot}의 승인 요청: `,
        secretAsk: `${values.bot}에서 시크릿 ${values.name}이(가) 필요합니다. 컴퓨터나 휴대폰 앱에서 입력해 주세요.`,
        secretAskConnection: `${values.bot}에서 ${values.name}이(가) 필요합니다. PC Muse의 설정 → Jubian에서 저장하고 카드로 돌아오세요. 채팅으로 보내지 마세요.`,
        viewShow: `${values.bot}에서 카드를 보냈습니다. 컴퓨터나 휴대폰 앱에서 응답해 주세요.`,
        answered: '응답함',
        numbers: '번호로 답장',
        numbersMulti: '공백으로 구분하여 번호로 답장',
        allow: '한 번 허용',
        reject: '거부',
      },
      es: {
        requested: 'Se envió una solicitud de conexión a Muse; permítela en Ajustes → IM en el ordenador.',
        unbound: 'Este bot de IM aún no está vinculado a un Bot; elige uno en Ajustes de Muse → IM.',
        unboundGroup: 'Este grupo aún no está vinculado; elige un grupo o un Bot en Ajustes de Muse → IM.',
        newChat: 'Empecé una conversación nueva.',
        newBusy: 'Sigo trabajando; espera a que termine o envía /stop y luego /new.',
        newGroup: 'Este chat va a un grupo de Bots, que no admite /new; empieza un tema nuevo en Muse.',
        noCommands: 'Aquí solo quien tiene permiso puede usar comandos o aprobar acciones.',
        roleGroup: `Grupo de ${values.platform}`,
        roleDirect: `Chat de ${values.platform}`,
        connected: `Conectado — ya puedes hablar con ${values.target}.`,
        stopped: 'Detenido.',
        idle: 'No hay nada en curso.',
        stale: 'Esta tarjeta ya fue respondida.',
        noFile: 'Este archivo no se puede enviar por aquí; envíalo desde el ordenador.',
        unreadable: 'Todavía no puedo leer este tipo de mensaje; envía texto, una imagen o un archivo.',
        greeting: `Hola, soy ${values.name}.`,
        question: `${values.bot} pregunta: `,
        approval: `${values.bot} pide aprobación: `,
        secretAsk: `${values.bot} necesita la clave ${values.name} — rellénala en el ordenador o en la app móvil.`,
        secretAskConnection: `${values.bot} necesita ${values.name}. Guárdala en Ajustes → Jubian en Muse para escritorio y vuelve a la tarjeta. No la envíes por el chat.`,
        viewShow: `${values.bot} compartió una tarjeta — respóndela en el ordenador o en la app móvil.`,
        answered: 'respondido',
        numbers: 'responde con el número',
        numbersMulti: 'responde con los números separados por espacios',
        allow: 'Permitir una vez',
        reject: 'Rechazar',
      },
      fr: {
        requested: 'Une demande de connexion a été envoyée à Muse ; autorisez-la dans Paramètres → IM sur l’ordinateur.',
        unbound: 'Ce bot IM n’est pas encore lié à un Bot ; choisissez-en un dans Paramètres Muse → IM.',
        unboundGroup: 'Ce groupe n’est pas encore lié ; choisissez un groupe ou un Bot dans Paramètres Muse → IM.',
        newChat: 'Nouvelle conversation commencée.',
        newBusy: 'Je travaille encore ; attendez la fin ou envoyez /stop, puis /new.',
        newGroup: 'Ce chat est relié à un groupe de Bots, qui n’accepte pas /new ; commencez un nouveau sujet dans Muse.',
        noCommands: 'Ici, seules les personnes autorisées peuvent utiliser les commandes ou approuver.',
        roleGroup: `Groupe ${values.platform}`,
        roleDirect: `Chat ${values.platform}`,
        connected: `Connecté — vous pouvez maintenant parler à ${values.target}.`,
        stopped: 'Arrêté.',
        idle: 'Rien n’est en cours.',
        stale: 'Cette carte a déjà reçu une réponse.',
        noFile: 'Ce fichier ne peut pas être envoyé ici ; envoyez-le depuis l’ordinateur.',
        unreadable: 'Je ne peux pas encore lire ce type de message ; envoyez du texte, une image ou un fichier.',
        greeting: `Bonjour, je suis ${values.name}.`,
        question: `${values.bot} demande : `,
        approval: `${values.bot} demande une approbation : `,
        secretAsk: `${values.bot} a besoin de la clé ${values.name} — renseignez-la sur l’ordinateur ou l’application mobile.`,
        secretAskConnection: `${values.bot} a besoin de ${values.name}. Enregistrez-la dans Réglages → Jubian sur Muse pour ordinateur, puis revenez à la carte. Ne l’envoyez pas dans le chat.`,
        viewShow: `${values.bot} a partagé une carte — répondez-y sur l’ordinateur ou l’application mobile.`,
        answered: 'répondu',
        numbers: 'répondez avec le numéro',
        numbersMulti: 'répondez avec les numéros séparés par des espaces',
        allow: 'Autoriser une fois',
        reject: 'Refuser',
      },
      de: {
        requested: 'Eine Verbindungsanfrage wurde an Muse gesendet; erlaube sie am Computer unter Einstellungen → IM.',
        unbound: 'Dieser IM-Bot ist noch keinem Bot zugewiesen; wähle einen in den Muse-Einstellungen → IM.',
        unboundGroup: 'Diese Gruppe ist noch nicht zugewiesen; wähle eine Gruppe oder einen Bot in den Muse-Einstellungen → IM.',
        newChat: 'Neues Gespräch begonnen.',
        newBusy: 'Ich arbeite noch – warte, bis es fertig ist, oder sende /stop und dann /new.',
        newGroup: 'Dieser Chat geht an eine Bot-Gruppe, die /new nicht kennt; beginne in Muse ein neues Thema.',
        noCommands: 'Hier dürfen nur berechtigte Personen Befehle nutzen oder Aktionen freigeben.',
        roleGroup: `${values.platform}-Gruppe`,
        roleDirect: `${values.platform}-Chat`,
        connected: `Verbunden — du kannst jetzt mit ${values.target} sprechen.`,
        stopped: 'Gestoppt.',
        idle: 'Aktuell läuft nichts.',
        stale: 'Diese Karte wurde bereits beantwortet.',
        noFile: 'Diese Datei kann hier nicht gesendet werden; sende sie am Computer.',
        unreadable: 'Diese Art von Nachricht kann ich noch nicht lesen; sende Text, ein Bild oder eine Datei.',
        greeting: `Hallo, ich bin ${values.name}.`,
        question: `${values.bot} fragt: `,
        approval: `${values.bot} bittet um Freigabe: `,
        secretAsk: `${values.bot} benötigt den Schlüssel ${values.name} — gib ihn am Computer oder in der Smartphone-App ein.`,
        secretAskConnection: `${values.bot} benötigt den ${values.name}. Speichere ihn am Computer in Muse unter Einstellungen → Jubian und kehre zur Karte zurück. Sende ihn nie im Chat.`,
        viewShow: `${values.bot} hat eine Karte geteilt — beantworte sie am Computer oder in der Smartphone-App.`,
        answered: 'beantwortet',
        numbers: 'mit der Nummer antworten',
        numbersMulti: 'mit durch Leerzeichen getrennten Nummern antworten',
        allow: 'Einmal erlauben',
        reject: 'Ablehnen',
      },
    }
    return (table[lang] ?? table.en)[key] ?? key
  }

  // ---------------------------------------------------------------- runtime file
  const runtimes = new Map() // id → { data: {runtime, cards, open}, timer }
  const runtimeOf = async (id) => {
    let held = runtimes.get(id)
    if (held !== undefined) return held
    let data
    try {
      data = JSON.parse(await readFile(join(imDir, `${id}.json`), 'utf8'))
    } catch { data = undefined }
    // A second reader may have won, or the connection may have been removed.
    if (runtimes.has(id)) return runtimes.get(id)
    held = {
      data: {
        runtime: data?.runtime !== null && typeof data?.runtime === 'object' ? data.runtime : {},
        cards: data?.cards !== null && typeof data?.cards === 'object' ? data.cards : {},
      },
      timer: undefined,
    }
    if (connections()[id] !== undefined) runtimes.set(id, held)
    return held
  }
  const scheduleWrite = (id) => {
    const held = runtimes.get(id)
    if (held === undefined || held.timer !== undefined) return
    held.timer = setTimeout(() => {
      held.timer = undefined
      void writeRuntime(id).catch(error => rt.warn('ds-bot: im runtime %s not saved: %s', id, error))
    }, RUNTIME_SAVE_MS)
    held.timer.unref?.()
  }
  const writeRuntime = (id) => {
    const held = runtimes.get(id)
    if (held === undefined) return Promise.resolve()
    const job = (held.writing ?? Promise.resolve()).then(() => persistRuntime(id, held))
    held.writing = job.catch(() => {})
    return job
  }
  const persistRuntime = async (id, held) => {
    if (runtimes.get(id) !== held || connections()[id] === undefined || rt.readOnly() !== undefined) return
    await mkdir(imDir, { recursive: true })
    const temp = join(imDir, `${id}.${process.pid}.tmp`)
    try {
      await writeFile(temp, JSON.stringify(held.data), { encoding: 'utf8', mode: 0o600 })
      await chmod(temp, 0o600)
      await replaceFile(temp, join(imDir, `${id}.json`))
    } catch (error) {
      await rm(temp, { force: true }).catch(() => {})
      throw error
    }
  }
  const runtimeEnv = async (id) => {
    const held = await runtimeOf(id)
    return {
      get: () => held.data.runtime,
      set: (patch) => {
        Object.assign(held.data.runtime, patch)
        scheduleWrite(id)
      },
    }
  }
  // Sent cards: cardKey → [{ chatKey, messageId, answer? }]. Persisted so a restart
  // does not send a card twice; an `answer` marks it settled from this side.
  const cardsOf = async (id) => (await runtimeOf(id)).data
  const markCard = async (id, cardKey, chatKey, messageId, body) => {
    const data = await cardsOf(id)
    const entries = data.cards[cardKey] ?? []
    const held = entries.find(entry => entry.chatKey === chatKey)
    if (held !== undefined) {
      held.messageId = messageId ?? held.messageId
      held.text = body ?? held.text
    } else {
      entries.push({ chatKey, messageId, text: body })
    }
    data.cards[cardKey] = entries
    scheduleWrite(id)
  }
  const unmarkCard = async (id, cardKey, chatKey) => {
    const data = await cardsOf(id)
    const entries = data.cards[cardKey]
    if (entries === undefined) return
    const kept = entries.filter(entry => entry.chatKey !== chatKey)
    if (kept.length === entries.length) return
    if (kept.length === 0) delete data.cards[cardKey]
    else data.cards[cardKey] = kept
    scheduleWrite(id)
  }
  const settleCard = async (id, cardKey, answer) => {
    const data = await cardsOf(id)
    const entries = data.cards[cardKey]
    if (entries === undefined) return
    for (const entry of entries) entry.answer ??= answer
    scheduleWrite(id)
  }

  // ------------------------------------------------------------- connections
  const connections = () => (state.im ??= { connections: {} }).connections
  const adaptersFor = () => Object.keys(adapters)
  const hasSecrets = conn => Object.values(conn.secrets ?? {}).every(name => rt.secretValue(name) !== undefined)
  const fieldsOf = (conn) => {
    const fields = { ...conn.settings }
    for (const [key, name] of Object.entries(conn.secrets ?? {})) fields[key] = rt.secretValue(name)
    return fields
  }
  // The reason a request failed, with the chain under it: `fetch failed` alone
  // hides the DNS, TLS or connection error that the user needs (#1120).
  const reasonOf = (error) => {
    const parts = []
    for (let at = error, depth = 0; at !== undefined && at !== null && depth < 4; at = at.cause, depth += 1) {
      const text = typeof at === 'string' ? at : at?.message
      if (typeof text === 'string' && text.trim() !== '' && !parts.includes(text.trim())) parts.push(text.trim())
    }
    return parts.length === 0 ? 'The connection failed' : parts.join(': ')
  }

  // The reason can quote the request URL, and a platform URL carries the token:
  // keep the secret field values, also as they appear in a URL, out of the text before it
  // reaches the UI or the log.
  const scrub = (text, fields, platform) => {
    let out = text
    for (const field of platform.fields) {
      const value = fields[field.key]
      if (!field.secret || typeof value !== 'string' || value.length < 4) continue
      for (const form of new Set([value, encodeURIComponent(value)])) out = out.split(form).join('***')
    }
    return out
  }
  const checkAccount = async (platform, fields, env) => {
    try {
      return await adapters[platform.id].check(fields, env)
    } catch (error) {
      throw new Error(scrub(rt.redactSecrets(reasonOf(error)), fields, platform))
    }
  }

  const envFor = async (conn, runtime) => ({
    fetch: globalThis.fetch,
    WebSocket: globalThis.WebSocket,
    config: rt.config.im?.[conn.platform],
    runtime: runtime ?? await runtimeEnv(conn.id),
    log: { warn: (template, ...args) => rt.warn(template, ...args) },
    uploadFile: async (sessionId, file) => {
      const uploads = ctx.get?.('fileUploads')
      if (typeof uploads?.uploadStream !== 'function') throw new Error('no upload service')
      const data = file.data?.[Symbol.asyncIterator] !== undefined ? file.data : (async function* () { yield file.data })()
      const value = await uploads.uploadStream({ sessionId, data, name: file.name })
      return value.receiptId
    },
  })

  // ------------------------------------------------------------------ send out
  /** @type {Map<string, {handle:any, queues:Map<string, {jobs:any[], retry?:any}>}>} */
  const runners = new Map()
  const statuses = new Map()
  /** @type {Map<string, Map<string, {state:string, error?:string, at:number}>>} */
  const sendStatuses = new Map()
  const failedSends = new Map()
  const pendingSends = new Map()
  const outboundWork = new Set()
  const trackOutbound = (work) => {
    outboundWork.add(work)
    const done = () => { outboundWork.delete(work) }
    work.then(done, done)
    return work
  }
  const imWhenIdle = async () => {
    // Dispatch and drains can add work on a different chat while we wait.
    do {
      await Promise.allSettled(outboundWork)
    } while (outboundWork.size > 0)
  }
  const setPendingSend = (id, chatKey, entry) => {
    let chats = pendingSends.get(id)
    if (chats === undefined) pendingSends.set(id, chats = new Map())
    chats.set(chatKey, entry)
  }
  const clearPendingSend = (id, chatKey, entry) => {
    if (entry === undefined) return
    const chats = pendingSends.get(id)
    if (chats?.get(chatKey) === entry) {
      chats.delete(chatKey)
      if (chats.size === 0) pendingSends.delete(id)
    }
    entry.resolve()
  }
  const failedFor = (id, chatKey) => {
    let chats = failedSends.get(id)
    if (chats === undefined) failedSends.set(id, chats = new Map())
    let jobs = chats.get(chatKey)
    if (jobs === undefined) chats.set(chatKey, jobs = [])
    return jobs
  }
  const setStatus = (id, next) => {
    // Adapter errors can echo platform responses that quote the token; keep them out of the UI and logs.
    if (typeof next.error === 'string' && next.error !== '') return statuses.set(id, { ...next, error: rt.redactSecrets(next.error), at: Date.now() })
    return statuses.set(id, { ...next, at: Date.now() })
  }
  const setSendStatus = (id, chatKey, next) => {
    if (next === undefined) {
      const byChat = sendStatuses.get(id)
      if (byChat === undefined) return
      byChat.delete(chatKey)
      if (byChat.size === 0) sendStatuses.delete(id)
      return
    }
    let byChat = sendStatuses.get(id)
    if (byChat === undefined) sendStatuses.set(id, byChat = new Map())
    const error = typeof next.error === 'string' && next.error !== '' ? rt.redactSecrets(next.error) : next.error
    byChat.set(chatKey, { ...next, error, at: Date.now() })
  }
  const combinedStatus = (id) => {
    const adapter = statuses.get(id)
    if (adapter?.state === 'error' || adapter?.state === 'off') return adapter
    const byChat = sendStatuses.get(id)
    if (byChat !== undefined && byChat.size > 0) {
      let picked
      for (const entry of byChat.values()) {
        if (picked === undefined || (picked.state !== 'error' && entry.state === 'error') || (picked.state === entry.state && entry.at > picked.at)) {
          picked = entry
        }
      }
      if (picked !== undefined && (picked.state === 'error' || adapter === undefined || adapter.state === 'ready' || adapter.state === 'connecting')) {
        return picked
      }
    }
    return adapter
  }
  // What a chat is bound to. Without a binding a private chat, and a group set to follow it,
  // answers through the connection's Bot; any other group has no target.
  const targetOf = (conn, chat) => chat.target ?? (chat.kind === 'direct' || chat.follow === true ? { botId: conn.botId } : undefined)
  const targetsOf = conn => Object.entries(conn.chats ?? {}).map(([chatKey, chat]) => ({ chatKey, chat, target: targetOf(conn, chat) }))

  // ------------------------------------------------------------ reply origin
  // A reply leaves the app only for the chat that asked for the turn that produced it.
  // An IM message starts a turn carrying the request it came in on; every other way a
  // turn starts — the Web UI, a peer Bot's message, a scheduled task, work picked up
  // after a restart — has no IM origin, and its replies, views and cards stay in the app.
  // Nothing is persisted: after a restart there is no origin, so nothing goes out. A
  // Bot's origin lives until its turn ends or another source joins it, however long the
  // turn runs; a group's own Session ends its relay turn at once while its members keep
  // working, so its origin lives until another source writes in the group or the user
  // is unpaired. A request lives until the message it names is admitted, however long
  // that message waits in the queue behind a busy Bot.
  const paired = (conn, senderId) => (conn.paired ?? []).some(entry => entry.id === senderId)
  // Who may talk to the bot and who may use its commands. In a private chat, "paired"
  // admits only people approved under Accounts (the allowlist) and "everyone" admits anyone
  // who writes. In a group anyone may talk: each message tells the Bot who wrote it and
  // whether that person is on the allowlist (groupLabel), and the Bot weighs that itself.
  // Commands are /stop, /new and answering an approval or a card button, which act without
  // the Bot: "all" allows everyone approved to talk, "owner" only the connection owner, and
  // in a group only people on the allowlist. A person's own setting under Accounts
  // overrides the scene's; the owner may always.
  const ACCESS_SCENE = { who: 'paired', commands: 'all' }
  const sceneOf = (conn, kind) => ({ ...ACCESS_SCENE, ...(conn.access?.[kind === 'group' ? 'group' : 'direct'] ?? {}) })
  const approved = (conn, kind, senderId) => paired(conn, senderId) || (kind !== 'group' && sceneOf(conn, kind).who === 'everyone')
  const mayTalk = (conn, kind, senderId) => kind === 'group' || approved(conn, kind, senderId)
  const canCommand = (conn, kind, senderId) => {
    if (senderId !== undefined && senderId === conn.paired?.[0]?.id) return true
    if (!approved(conn, kind, senderId)) return false
    const own = (conn.paired ?? []).find(entry => entry.id === senderId)?.commands
    return own === undefined ? sceneOf(conn, kind).commands === 'all' : own === true
  }
  // A group either hands its Bot only the messages that @ it ("mention", the default) or
  // every message ("all"); a group with no setting of its own follows the dsh-im account's
  // group mode (`allowKnownGroup`). Only a chat already on record can read every message.
  const GROUP_RESPONSE_MODES = new Set(['mention', 'all'])
  const readsEveryMessage = (chat, msg) => chat !== undefined
    && (chat.responseMode === 'all' || (chat.responseMode === undefined && msg.allowKnownGroup === true))
  // The line that opens a group message for the Bot: the chat, who wrote, whether that person is on
  // the allowlist, and whether the message @-mentions the Bot. Names lose line breaks so the line ends at its newline.
  const oneLine = value => String(value ?? '').replace(/[\r\n]+/g, ' ').trim()
  const groupLabel = (conn, chat, msg) => {
    const who = msg.sender.id !== undefined && msg.sender.id === conn.paired?.[0]?.id ? 'the owner'
      : paired(conn, msg.sender.id) ? 'on the allowlist' : 'not on the allowlist'
    const name = oneLine(msg.sender.name) || oneLine(msg.sender.id) || 'someone'
    return `[Chat app group "${oneLine(chat.title || msg.chat.title)}" · ${name} · ${who}${msg.mentioned === true ? '' : ' · did not @ you'}]`
  }
  // Session id → the chat its running turn came from.
  const origins = new Map()
  const mixed = new Set()
  const withheldOrigins = new Map()
  const withheldQuestions = new Map()
  const sentQuestions = new Set()
  const setWithheldOrigin = (sessionId, value) => {
    withheldOrigins.delete(sessionId)
    withheldOrigins.set(sessionId, value)
    while (withheldOrigins.size > WITHHELD_ORIGINS_MAX) withheldOrigins.delete(withheldOrigins.keys().next().value)
  }
  const markWithheldOrigin = (id, reason, platform) => {
    if (!withheldOrigins.has(id)) setWithheldOrigin(id, { reason, platform })
  }
  const platformOfOrigin = id => connections()[id]?.platform
  const feishuTurns = new Map()
  const cancelFeishuTurn = sessionId => {
    feishuTurns.get(sessionId)?.cancel()
    feishuTurns.delete(sessionId)
  }
  // Session id → the working reactions on the messages its running turn answers, taken off
  // when the turn ends. A reaction is only a mark: it never waits for a send queue, and a
  // refusal (Feishu without the reactions scope, say) is logged once and costs nothing else.
  const workMarks = new Map()
  const markFailures = new Set()
  const markWorking = (conn, msg) => {
    const handle = runners.get(conn.id)?.handle
    if (typeof handle?.addReaction !== 'function' || typeof handle.removeReaction !== 'function' || !msg.messageId) return undefined
    return beginStatusReaction({
      add: signal => handle.addReaction(msg.messageId, WORKING_REACTION, { signal }),
      remove: (reactionId, signal) => handle.removeReaction(msg.messageId, reactionId, { signal }),
      warn: (kind, error) => {
        const reason = `${kind}:${error?.status ?? ''}:${error?.code ?? ''}`
        if (markFailures.has(reason)) return
        markFailures.add(reason)
        rt.warn('ds-bot: %s working reaction %s failed (HTTP %s, code %s): %s', conn.platform, kind, error?.status ?? 'none', error?.code ?? 'none', String(error?.message ?? error).slice(0, 200))
      },
    })
  }
  const holdWorkMark = (sessionId, mark) => {
    const held = workMarks.get(sessionId) ?? new Set()
    held.add(mark)
    workMarks.set(sessionId, held)
  }
  const clearWorkMarks = sessionId => {
    for (const mark of workMarks.get(sessionId) ?? []) void mark.clear()
    workMarks.delete(sessionId)
  }

  // The target a chat currently points at, as a comparable string.
  const bindingOf = (conn, chatKey) => {
    const chat = conn?.chats?.[chatKey]
    if (chat === undefined) return undefined
    const target = targetOf(conn, chat)
    if (target?.botId !== undefined) return `bot:${target.botId}`
    if (target?.roomId !== undefined) return `room:${target.roomId}`
    return undefined
  }
  // Turns that may be a member's late result waking a group up again: wait for the first
  // message of the turn before dropping the chat's origin (see the turn/start handler).
  const pendingReset = new Set()
  // Request id of an IM message → the chat it came from, until that message shows up.
  const requests = new Map()
  // IM origin held across a part switch until the resumed/handoff message opens.
  const resumedOrigins = new Map()
  const holdImOrigin = (sessionId) => {
    if (sessionId === undefined || mixed.has(sessionId)) return undefined
    const entry = origins.get(sessionId)
    if (entry === undefined) return undefined
    const token = randomUUID()
    resumedOrigins.set(token, { ...entry, activeOn: sessionId })
    return token
  }
  const peekImOrigin = (sessionId, token) => {
    const entry = token === undefined ? undefined : resumedOrigins.get(token)
    if (entry === undefined) return
    claimOrigin(sessionId, entry.connId, entry.chatKey, entry.senderId, entry.binding, entry.reply)
    if (!mixed.has(sessionId)) entry.activeOn = sessionId
  }
  const dropImOrigin = (token) => {
    if (token !== undefined) resumedOrigins.delete(token)
  }
  const detachHeldOrigin = (sessionId) => {
    for (const held of resumedOrigins.values()) if (held.activeOn === sessionId) held.activeOn = undefined
  }
  const topicOf = reply => reply?.threadId ?? reply?.rootId
  const claimOrigin = (sessionId, connId, chatKey, senderId, binding, reply) => {
    if (sessionId === undefined || connId === undefined) return
    if (turnWork.get(sessionId)?.api) {
      markWithheldOrigin(sessionId, 'API turn cannot claim an IM origin', platformOfOrigin(connId))
      return
    }
    if (mixed.has(sessionId)) {
      markWithheldOrigin(sessionId, 'turn origin was dropped or mixed', platformOfOrigin(connId))
      return
    }
    const previous = origins.get(sessionId)
    if (previous !== undefined && (previous.connId !== connId || previous.chatKey !== chatKey
      || previous.senderId !== senderId || topicOf(previous.reply) !== topicOf(reply))) {
      dropOrigin(sessionId)
      return
    }
    for (const [token, held] of resumedOrigins) {
      if (held.activeOn === sessionId && (held.connId !== connId || held.chatKey !== chatKey
        || held.senderId !== senderId || topicOf(held.reply) !== topicOf(reply))) {
        resumedOrigins.delete(token)
      }
    }
    let bound = binding
    if (bound === undefined) {
      const conn = Object.values(connections()).find(item => item.id === connId)
      bound = conn === undefined ? undefined : bindingOf(conn, chatKey)
    }
    origins.set(sessionId, { connId, chatKey, senderId, binding: bound, reply, at: Date.now() })
  }
  const dropOrigin = (sessionId) => {
    const origin = origins.get(sessionId)
    if (origin) markWithheldOrigin(sessionId, 'turn origin was dropped or mixed', platformOfOrigin(origin.connId))
    cancelFeishuTurn(sessionId)
    origins.delete(sessionId)
    mixed.add(sessionId)
    for (const [token, held] of resumedOrigins) if (held.activeOn === sessionId) resumedOrigins.delete(token)
  }
  const resetOrigin = (sessionId) => {
    withheldOrigins.delete(sessionId)
    cancelFeishuTurn(sessionId)
    origins.delete(sessionId)
    mixed.delete(sessionId)
  }
  /**
   * The connection and chat a Session's replies go to, or undefined when nothing may
   * leave: no origin, its connection gone, its chat gone, the user who asked no longer
   * paired, or the chat no longer pointing at the target whose turn asked. A card goes
   * out on this connection alone.
   */
  const resolveOrigin = (entry) => {
    if (entry === undefined) return undefined
    const conn = Object.values(connections()).find(item => item.id === entry.connId)
    if (conn === undefined || !runners.has(conn.id)) return undefined
    const chat = conn.chats?.[entry.chatKey]
    if (chat === undefined) return undefined
    if (entry.senderId !== undefined && !mayTalk(conn, chat.kind, entry.senderId)) return undefined
    // The chat may have been unbound or pointed at another Bot or group while the work
    // it started keeps running; that work's late lines must not follow the old origin.
    if (entry.binding === undefined || bindingOf(conn, entry.chatKey) !== entry.binding) return undefined
    return { conn, chatKey: entry.chatKey, chat: entry.reply === undefined ? chat : { ...chat, reply: entry.reply } }
  }
  const originOf = sessionId => resolveOrigin(origins.get(sessionId))
  const warnWithheldOrigin = (sessionId, turn) => {
    const withheld = withheldOrigins.get(sessionId)
    if (withheld?.warned === true) return
    const origin = origins.get(sessionId)
    if (withheld === undefined && origin === undefined) return
    const reason = withheld?.reason ?? 'IM origin is no longer routable'
    const platform = withheld?.platform ?? platformOfOrigin(origin?.connId)
    setWithheldOrigin(sessionId, { reason, platform, warned: true })
    rt.warn('ds-bot: IM reply withheld: %s (session=%s turn=%s source=%s)', reason, sessionId,
      Number.isInteger(turn) ? turn : 'unknown', imPlatform(platform)?.id ?? 'unknown')
  }
  const withheldReasonCode = (reason) => {
    if (reason === 'unknown IM request') return 'unknown-request'
    if (reason === 'API turn cannot claim an IM origin') return 'api-turn'
    if (reason === 'IM origin is no longer routable') return 'unroutable'
    return 'mixed-origin'
  }
  const pruneQuestionImState = () => {
    const openIds = new Set(Object.values(state.questions ?? {}).map(question => question?.id).filter(Boolean))
    for (const id of withheldQuestions.keys()) if (!openIds.has(id)) withheldQuestions.delete(id)
    for (const id of sentQuestions) if (!openIds.has(id)) sentQuestions.delete(id)
  }
  const questionImWithheld = (sessionId, question) => {
    if (question === undefined || typeof question.id !== 'string' || question.id === '') return undefined
    if (rt.groupOwners.has(sessionId) || sentQuestions.has(question.id)) return undefined
    const cached = withheldQuestions.get(question.id)
    if (cached !== undefined) return cached
    if (originOf(sessionId) !== undefined) return undefined
    const withheld = withheldOrigins.get(sessionId)
    const liveOrigin = origins.get(sessionId)
    if (withheld === undefined && liveOrigin === undefined) return undefined
    const reason = withheld?.reason ?? 'IM origin is no longer routable'
    const rawPlatform = withheld?.platform ?? platformOfOrigin(liveOrigin?.connId)
    const platform = imPlatform(rawPlatform)?.id
    const entry = {
      reason: withheldReasonCode(reason),
      ...(platform !== undefined ? { platform } : {}),
    }
    withheldQuestions.set(question.id, entry)
    return entry
  }
  const recordWithheldQuestions = () => {
    pruneQuestionImState()
    for (const [sessionId, question] of Object.entries(state.questions ?? {})) {
      if (questionImWithheld(sessionId, question) !== undefined) {
        warnWithheldOrigin(sessionId, turnWork.get(sessionId)?.turn)
      }
    }
  }
  // Muse: the chat this Session's current turn answers, if a chat app asked for it.
  rt.imOriginOf = originOf
  const rememberRequest = (requestId, conn, chatKey, senderId, reply, feishu, mark) => {
    // The binding is captured when the message arrives, not when it is admitted: a chat
    // rebound while the message waits in the queue still answers the target that asked.
    requests.set(requestId, { connId: conn.id, chatKey, senderId, binding: bindingOf(conn, chatKey), reply, feishu, mark, at: Date.now() })
  }
  // The Session a Bot writes into now, for a card that carries no Session of its own.
  const chatOfBot = botId => rt.botOf(botId) === undefined ? undefined : rt.chatOf(botId)
  // A card answered here continues that turn: its replies belong to this chat too.
  const claimChat = (conn, chat, senderId) => {
    const target = targetOf(conn, conn.chats?.[chat.key] ?? chat)
    const sessionId = target?.roomId !== undefined ? (rt.roomOf(target.roomId)?.sessionId ?? target.roomId) : chatOfBot(target?.botId)
    claimOrigin(sessionId, conn.id, chat.key, senderId, undefined, chat.reply)
  }

  const failClass = (error) => {
    if (error?.refused === true) return 'drop'
    if (error?.permanent === true || (typeof error?.status === 'number' && error.status >= 400 && error.status < 500 && error.status !== 429)) return 'permanent'
    if (error?.unknown === true || error?.stopped === true) return 'drop'
    return 'retry'
  }

  const enqueue = (conn, chatKey, job) => {
    const runner = runners.get(conn.id)
    if (runner === undefined) {
      void Promise.resolve(job.onDrop?.()).catch(() => {})
      return
    }
    let queue = runner.queues.get(chatKey)
    if (queue === undefined) runner.queues.set(chatKey, queue = { jobs: [] })
    job.attempts = 0
    queue.jobs.push(job)
    if (!queue.draining && queue.jobs.length === 1) void drain(conn, chatKey)
  }
  const failMessage = error => String(error?.message ?? error).slice(0, 300)
  const retainFailed = (id, chatKey, job, errorText, insertBefore) => {
    const list = failedFor(id, chatKey)
    const idx = insertBefore !== undefined ? list.indexOf(insertBefore) : -1
    if (idx !== -1) list.splice(idx, 0, job)
    else list.push(job)
    setSendStatus(id, chatKey, { state: 'error', error: errorText })
    job.observe?.({ state: 'failed', reason: rt.redactSecrets(errorText) })
  }
  const sendFile = async (runner, job) => {
    const { root, path, id, name, identity } = job.file
    const { handle } = runner
    if (typeof handle.sendFile !== 'function') {
      throw Object.assign(new Error('the chat is no longer available for file delivery'), { refused: true })
    }
    const data = await readWorkFile({ root, path, identity, limit: handle.fileLimit, inData: rt.inData })
    if (runner.stopped || !job.allowed()) {
      throw Object.assign(new Error('the connection or chat changed'), { refused: true })
    }
    return handle.sendFile(job.chat, { id, name, data })
  }
  const clearSettledSendStatus = (id, chatKey, runner, settled) => {
    if (connections()[id] === undefined || (failedSends.get(id)?.get(chatKey)?.length ?? 0) > 0) return
    const current = runners.get(id)
    const activeDone = !runner.stopped && current === runner
    const waiterDone = settled?.waiter !== undefined && current === settled.waiter.runner && (current.queues.get(chatKey)?.jobs.length ?? 0) === 0
    if (activeDone || waiterDone) setSendStatus(id, chatKey, undefined)
  }
  const drain = (conn, chatKey) => trackOutbound(drainQueue(conn, chatKey))
  const drainQueue = async (conn, chatKey) => {
    const runner = runners.get(conn.id)
    const queue = runner?.queues.get(chatKey)
    // A reserved slot has no handle until connect() lands; start() re-kicks
    // anything queued in the meantime.
    if (runner?.handle === undefined || queue === undefined || queue.draining) return
    clearTimeout(queue.retry)
    queue.retry = undefined
    queue.draining = true
    try {
      while (!runner.stopped && queue.jobs.length > 0) {
        const prior = pendingSends.get(conn.id)?.get(chatKey)
        if (prior !== undefined) {
          await prior.promise
          continue
        }
        const job = queue.jobs[0]
        queue.sending = true
        let sent
        try {
          if (job.allowed !== undefined && !job.allowed()) {
            throw Object.assign(new Error('the connection or chat changed'), { refused: true })
          }
          sent = job.file === undefined ? await runner.handle.send(job.chat, job) : await sendFile(runner, job)
        } catch (error) {
          queue.sending = false
          const settled = queue.stoppedSend
          queue.stoppedSend = undefined
          const how = failClass(error)
          if (error?.unknown === true && linkOf(conn) !== undefined) {
            queue.jobs.shift()
            job.observe?.({ state: 'unconfirmed' })
            clearPendingSend(conn.id, chatKey, settled)
            if (!runner.stopped) setSendStatus(conn.id, chatKey, { state: 'error', error: failMessage(error) })
            rt.warn('ds-bot: %s reply outcome could not be confirmed: %s', conn.platform, failMessage(error))
            continue
          }
          if (runner.stopped || connections()[conn.id] === undefined) {
            queue.jobs.shift()
            const waiter = settled?.waiter
            const replay = waiter !== undefined && !waiter.runner.stopped && runners.get(conn.id) === waiter.runner ? waiter : undefined
            if (connections()[conn.id] === undefined || stopped || how === 'drop') {
              job.observe?.(dropOutcome(error))
              await Promise.resolve(job.onDrop?.()).catch(() => {})
              clearSettledSendStatus(conn.id, chatKey, runner, settled)
              clearPendingSend(conn.id, chatKey, settled)
            } else if (replay !== undefined) {
              let nextQueue = replay.runner.queues.get(chatKey)
              if (nextQueue === undefined) replay.runner.queues.set(chatKey, nextQueue = { jobs: [] })
              job.attempts = 0
              nextQueue.jobs.unshift(job)
              clearPendingSend(conn.id, chatKey, settled)
              if (!nextQueue.draining) void drain(replay.conn, chatKey)
            } else {
              retainFailed(conn.id, chatKey, job, failMessage(error), settled?.firstRetained ?? queue.firstRetained)
              clearPendingSend(conn.id, chatKey, settled)
            }
            break
          }
          if (how === 'retry') {
            job.attempts += 1
            if (job.attempts < SEND_ATTEMPTS) {
              const backoff = Math.min(RETRY_MS * 2 ** (job.attempts - 1), RETRY_MAX_MS)
              const asked = Number(error?.retryAfter) > 0 ? Math.min(error.retryAfter * 1000, RETRY_MAX_MS) : backoff
              setSendStatus(conn.id, chatKey, { state: 'retrying', error: failMessage(error) })
              queue.retry = setTimeout(() => { void drain(conn, chatKey) }, asked)
              queue.retry.unref?.()
              return
            }
            // A failed job keeps its delivery callback: Try again resumes the same
            // message and card instead of dropping it or creating a second card.
            queue.jobs.shift()
            retainFailed(conn.id, chatKey, job, `Send failed after ${job.attempts} attempts: ${failMessage(error)}`)
            rt.warn('ds-bot: im send to %s failed after %d attempts: %s', chatKey, job.attempts, failMessage(error))
            continue
          }
          queue.jobs.shift()
          if (how === 'permanent') {
            retainFailed(conn.id, chatKey, job, failMessage(error))
            rt.warn('ds-bot: im send to %s failed: %s', chatKey, failMessage(error))
          } else {
            job.observe?.(dropOutcome(error))
            await Promise.resolve(job.onDrop?.()).catch(() => {})
            clearSettledSendStatus(conn.id, chatKey, runner, undefined)
          }
          continue
        }
        queue.sending = false
        queue.jobs.shift()
        const settled = queue.stoppedSend
        queue.stoppedSend = undefined
        job.observe?.({ state: 'sent' })
        if (connections()[conn.id] !== undefined) job.after?.(sent)
        clearSettledSendStatus(conn.id, chatKey, runner, settled)
        clearPendingSend(conn.id, chatKey, settled)
        if (runner.stopped || runners.get(conn.id) !== runner) break
      }
    } finally {
      queue.sending = false
      queue.draining = false
    }
  }
  const sendText = (conn, chat, body, buttons, after) => enqueue(conn, chat.key, { chat, text: body, buttons, after })
  const sendTo = (conn, chatKey, chat, body, buttons, after) => enqueue(conn, chatKey, { chat, text: body, buttons, after })
  const dropOutcome = error => error?.unknown === true ? { state: 'unconfirmed' }
    : { state: 'dropped', reason: error?.refused === true ? error.message : 'the connection closed' }
  const observeSend = (conn, chatKey, job) => new Promise((resolve) => {
    enqueue(conn, chatKey, { ...job, observe: resolve, onDrop: () => resolve(dropOutcome()) })
  })

  // ----------------------------------------------------------------- inbound
  const requested = (conn, msg) => {
    if ((conn.requests ?? []).some(entry => entry.id === msg.sender.id)) return false
    conn.requests = [...(conn.requests ?? []), { id: msg.sender.id, name: msg.sender.name, chatKey: msg.chat.key, chatKind: msg.chat.kind, chatTitle: msg.chat.title, ...(msg.chat.route !== undefined ? { route: msg.chat.route } : {}), at: Date.now() }]
    return true
  }

  const targetName = (conn, target) => {
    if (target?.botId !== undefined) return rt.botOf(target.botId)?.name
    if (target?.roomId !== undefined) return rt.roomOf(target.roomId)?.name
    return undefined
  }
  const resolveTarget = (conn, chat) => {
    const target = targetOf(conn, chat)
    if (target?.botId !== undefined && rt.botOf(target.botId) !== undefined) return target
    if (target?.roomId !== undefined && rt.roomOf(target.roomId) !== undefined) return target
    return undefined
  }

  // ------------------------------------------------------------- chat Bots
  // A chat with no binding of its own gets a Bot of its own the first time it writes,
  // filed under the platform's sidebar section, so every group and every private chat,
  // the connection owner's included, keeps its own context and memory. A private chat
  // without a binding (the owner's, before chat Bots covered it) gets one on its next
  // message. A chat whose own Bot was deleted gets a new one. With `chatBots: false` a chat
  // seen for the first time follows the connection's Bot instead, and keeps following it
  // when the setting changes. `manual` records that a chat has no target on purpose, so it gets no Bot
  // of its own: a private chat, or a group with `follow`, answers through the connection's
  // Bot, and any other group stays unbound until someone binds it.
  const newChat = (conn, fields) => ({ ...fields, at: Date.now(), ...(conn.chatBots === false ? { manual: true, ...(fields.kind === 'group' ? { follow: true } : {}) } : {}) })
  const wantsOwnBot = (conn, chat) => conn.chatBots !== false
    && (chat.target === undefined ? chat.manual !== true : chat.auto === true && resolveTarget(conn, chat) === undefined)
  // Muse: whether a chat app other than its owner's private chat writes into this Bot's own chat, now or
  // with the next new chat. People there can ask about anything said in that chat.
  const ownersChat = (conn, chat) => chat.kind === 'direct' && chat.personId !== undefined && chat.personId === conn.paired?.[0]?.id
  rt.imSharesChat = botId => Object.values(connections()).some(conn => conn.enabled !== false
    && ((conn.botId === botId && conn.chatBots === false)
      || targetsOf(conn).some(({ chat, target }) => target?.botId === botId && !wantsOwnBot(conn, chat) && !ownersChat(conn, chat))))
  // Muse: whether a chat app writes into this group, so people there are in the room as well.
  rt.imSharesRoom = roomId => Object.values(connections()).some(conn => conn.enabled !== false
    && targetsOf(conn).some(({ target }) => target?.roomId === roomId))
  // Muse: the chat-app chats bound to this group, with the key each is known by (feedback 0d48af1e).
  rt.imChatsOfRoom = roomId => Object.values(connections()).flatMap(conn => targetsOf(conn)
    .filter(({ target }) => target?.roomId === roomId)
    .map(({ chatKey, chat }) => ({ platform: platformLabel(conn), kind: chat.kind === 'group' ? 'group' : 'private chat', title: chat.title ?? '', chatKey, on: conn.enabled !== false })))
  const LOCAL_PLATFORM_NAMES = {
    zh: { feishu: '飞书', weixin: '微信', dingtalk: '钉钉', wecom: '企业微信', 'wecom-app': '企业微信应用', email: '邮件' },
    'zh-TW': { feishu: '飛書', weixin: '微信', dingtalk: '釘釘', wecom: '企業微信', 'wecom-app': '企業微信應用', email: '郵件' },
  }
  const platformLabel = (conn) => {
    if (conn.platform === 'feishu' && conn.settings?.domain === 'lark') return 'Lark'
    return LOCAL_PLATFORM_NAMES[langKey()]?.[conn.platform] ?? (conn.platform === 'feishu' ? 'Feishu' : imPlatform(conn.platform)?.name ?? conn.platform)
  }
  const chatBotBase = (conn, chatKey, chat, senderName) => {
    const label = platformLabel(conn)
    // A group goes by its own name only; a private chat by the person in it.
    const raw = String((chat.kind === 'group' ? chat.title : chat.title || senderName) ?? '').replace(/[@`\r\n]+/g, ' ').replace(/\s+/g, ' ').trim()
    return raw === '' ? `${label} ${chatKey.slice(-4)}` : nameProblem(raw) === undefined ? raw : `${label} ${raw}`
  }
  // idle-bots.js recognises a Bot nobody edited by this exact text (`MADE_INSTRUCTIONS`): change one, change both,
  // or unused chat Bots quietly stop being cleaned up.
  const chatBotInstructions = (conn, chat) => `You answer one ${platformLabel(conn)} ${chat.kind === 'group' ? 'group chat' : 'private chat'}; its messages come from the people in it, so reply in their language. When the work needs the rest of the team, pass it on with message_bot and tell the chat what you passed on.`
  // Feishu chat and open ids, which chat Bots were named after before names were read.
  const ID_NAME = /^o[cnu]_[0-9a-z]+$/i
  // A chat Bot keeps following its chat's name until someone renames it by hand.
  const followChatName = async (conn, chatKey, chat) => {
    if (chat.auto !== true || chat.target?.botId === undefined) return
    const bot = rt.botOf(chat.target.botId)
    if (bot === undefined || (chat.botName === undefined ? !ID_NAME.test(bot.name) : bot.name !== chat.botName)) return
    const base = chatBotBase(conn, chatKey, chat)
    if (base === bot.name || ID_NAME.test(base)) return
    try {
      const stale = /"o[cnu]_[0-9a-z]+"/i.test(bot.instructions ?? '')
      const name = rt.freshBotName(base)
      await rt.updateBot(bot.id, { name, ...(stale ? { instructions: chatBotInstructions(conn, chat) } : {}) })
      chat.botName = name
    } catch (error) {
      rt.warn('ds-bot: the Bot for the %s chat %s kept its name: %s', conn.platform, chatKey, error?.message ?? error)
    }
  }
  // One creation per chat even when its first messages arrive together.
  const makingBots = new Map()
  const makeChatBot = (conn, chatKey, chat, senderName) => {
    const key = `${conn.id}\u0000${chatKey}`
    const running = makingBots.get(key)
    if (running !== undefined) return running
    const work = (async () => {
      const label = platformLabel(conn)
      const bot = await rt.createBot({
        name: rt.freshBotName(chatBotBase(conn, chatKey, chat, senderName)),
        role: text(chat.kind === 'group' ? 'roleGroup' : 'roleDirect', { platform: label }),
        instructions: chatBotInstructions(conn, chat),
        section: label,
        greet: false,
      })
      chat.target = { botId: bot.id }
      chat.auto = true
      chat.botName = bot.name
      await rt.save()
      return { botId: bot.id }
    })().finally(() => { makingBots.delete(key) })
    makingBots.set(key, work)
    return work
  }
  const ensureChatBot = async (conn, chatKey, chat, senderName) => {
    if (!wantsOwnBot(conn, chat)) return
    try {
      await makeChatBot(conn, chatKey, chat, senderName)
    } catch (error) {
      // The chat then gets the unbound reply and can still be bound by hand.
      rt.warn('ds-bot: no Bot made for the %s chat %s: %s', conn.platform, chatKey, error?.message ?? error)
    }
  }

  // ----------------------------------------------------------- unused chat Bots
  // A Bot made for a chat that never held a conversation is deleted once its chat has been
  // quiet for the connection's `idleBotDays` (idle-bots.js decides, per Bot). The Bot's
  // Sessions and memory are archived by `deleteBot`; the chat stays registered with no
  // binding, so the next message that reaches it makes a new Bot as for any new chat.
  // Bots that were used are only listed, never deleted.
  const idleLogFile = join(rt.home, 'im-idle-bots.log')
  const botUsedElsewhere = (botId, conn, chatKey) => state.mainBotIds.includes(botId)
    || Object.values(connections()).some(other => other.botId === botId
      || Object.entries(other.chats ?? {}).some(([key, chat]) => chat.target?.botId === botId && !(other.id === conn.id && key === chatKey)))
    || Object.values(state.rooms ?? {}).some(room => room.members?.includes(botId))
  const sessionsOfBot = (bot) => [...new Set([bot.id, rt.chatOf(bot.id), ...(bot.segments ?? []).map(segment => segment.sessionId), ...openSessions(bot)].filter(Boolean))]
  // What the Session list, the schedule list and the connections say right now.
  const idleFacts = async () => {
    const listed = new Map()
    let rows
    try {
      rows = (await ctx.sessionController.list({}, AbortSignal.timeout(60_000))).items ?? []
    } catch (error) {
      return { problem: `the Session list could not be read: ${error?.message ?? error}` }
    }
    for (const row of rows) listed.set(row.sessionId, row)
    let tasks = []
    let available = false
    try {
      const view = await rt.scheduleEndpoint('schedules', {})
      available = view.available === true
      tasks = view.tasks ?? []
    } catch (error) {
      rt.warn('ds-bot: scheduled tasks could not be read for the unused chat Bot check: %s', error?.message ?? error)
    }
    return { listed, tasks, available }
  }
  const judgeChat = (conn, chatKey, now, facts) => {
    const chat = conn.chats?.[chatKey]
    const bot = chat?.target?.botId === undefined ? undefined : rt.botOf(chat.target.botId)
    if (chat === undefined || bot === undefined) return undefined
    const ids = sessionsOfBot(bot)
    const verdict = judge({
      conn,
      chat,
      bot,
      now,
      ready: statuses.get(conn.id)?.state === 'ready' && conn.enabled !== false,
      main: rt.isMain(bot.id),
      shared: botUsedElsewhere(bot.id, conn, chatKey),
      busy: busyOf({ botId: bot.id }),
      sessions: ids.map(id => facts.listed.get(id)),
      sessionCount: ids.length,
      parts: (bot.segments ?? []).length > 0 || (bot.openParts ?? []).length > 0,
      schedules: { available: facts.available, tasks: facts.tasks.filter(task => task.botId === bot.id) },
    })
    return { ...verdict, conn, chatKey, chat, bot }
  }
  // What the cleanup would do now, without doing it. `delete`: the Bots it would remove.
  // `history`: Bots made for a chat that has been quiet past the limit but did hold a
  // conversation, which it never deletes. `waiting`: quiet past the limit, but something
  // could not be confirmed yet (a task, a running turn, the connection, the Session list).
  const WAITING = new Set(['unknown-session', 'busy', 'scheduled', 'schedule-unknown', 'connection-not-ready'])
  const idleBotReport = async (now = Date.now()) => {
    const facts = await idleFacts()
    if (facts.problem !== undefined) return { problem: facts.problem, delete: [], history: [], waiting: [] }
    const out = { delete: [], history: [], waiting: [], scheduleKnown: facts.available }
    for (const conn of Object.values(connections())) {
      for (const chatKey of Object.keys(conn.chats ?? {})) {
        const entry = judgeChat(conn, chatKey, now, facts)
        if (entry === undefined) continue
        const group = entry.verdict === 'delete' ? out.delete : entry.reason === 'has-conversation' ? out.history : WAITING.has(entry.reason) ? out.waiting : undefined
        group?.push({ connection: conn.id, platform: conn.platform, chatKey, chat: entry.chat.title ?? chatKey, botId: entry.bot.id, bot: entry.bot.name, idleDays: entry.idleDays, reason: entry.reason })
      }
    }
    return out
  }
  // Written before the Bot goes and without waiting, so no await separates the log from the deletion.
  const writeIdleLog = (line) => {
    try {
      appendFileSync(idleLogFile, `${JSON.stringify(line)}\n`)
    } catch (error) {
      rt.warn('ds-bot: the unused chat Bot log could not be written: %s', error?.message ?? error)
    }
  }
  let cleaning
  // One pass: at most IDLE_BOT_PASS_LIMIT Bots, each judged again from fresh state right before it goes.
  const cleanIdleChatBots = (now = Date.now()) => {
    cleaning ??= (async () => {
      if (stopped || rt.readOnly() !== undefined) return { deleted: [] }
      await rt.load()
      const facts = await idleFacts()
      if (facts.problem !== undefined) {
        rt.warn('ds-bot: unused chat Bots not cleaned up: %s', facts.problem)
        return { deleted: [], problem: facts.problem }
      }
      if (!facts.available && Object.values(connections()).some(conn => idleDaysOf(conn) > 0 && Object.values(conn.chats ?? {}).some(chat => chat.auto === true))) {
        rt.warn('ds-bot: unused chat Bots not cleaned up: the scheduled tasks cannot be listed, so a Bot with a task could not be told apart')
      }
      const deleted = []
      for (const conn of Object.values(connections())) {
        for (const chatKey of Object.keys(conn.chats ?? {})) {
          if (deleted.length >= IDLE_BOT_PASS_LIMIT || stopped) break
          const first = judgeChat(conn, chatKey, now, facts)
          if (first?.verdict !== 'delete') continue
          // A pass can run for minutes, and a Bot used meanwhile (from the Web, by message_bot, through a group
          // chat) must stay: the Session list and the schedules are read again for this Bot, and nothing awaits
          // between that last look and the moment the Bot is taken out of its chat.
          const again = await idleFacts()
          if (again.problem !== undefined) {
            rt.warn('ds-bot: unused chat Bots not cleaned up any further: %s', again.problem)
            return { deleted, problem: again.problem }
          }
          const entry = judgeChat(fresh(conn.id) ?? conn, chatKey, Date.now(), again)
          if (entry?.verdict !== 'delete' || entry.bot.id !== first.bot.id) continue
          const line = { at: new Date().toISOString(), connection: conn.id, platform: conn.platform, chat: entry.chat.title ?? chatKey, chatKey, botId: entry.bot.id, bot: entry.bot.name, idleDays: entry.idleDays, reason: entry.reason }
          rt.warn('ds-bot: deleting the unused chat Bot "%s" of the %s chat "%s": %s', line.bot, line.platform, line.chat, line.reason)
          writeIdleLog(line)
          // The chat lets go of its Bot first: a message that comes while the Bot is on its way out makes a new one
          // instead of landing in a Session that is being archived.
          const { target, botName, auto } = entry.chat
          delete entry.chat.target
          delete entry.chat.botName
          delete entry.chat.auto
          try {
            await rt.deleteBot(entry.bot.id)
          } catch (error) {
            rt.warn('ds-bot: the unused chat Bot "%s" was not deleted: %s', line.bot, error?.message ?? error)
            writeIdleLog({ at: new Date().toISOString(), botId: line.botId, bot: line.bot, failed: String(error?.message ?? error).slice(0, 300) })
            // The Bot stays, so its chat gets it back, unless a new Bot was made for the chat meanwhile.
            const kept = fresh(conn.id)?.chats?.[chatKey]
            if (kept !== undefined && kept.target === undefined && rt.botOf(entry.bot.id) !== undefined) Object.assign(kept, { target, botName, auto })
            continue
          }
          // A state adopted from another host may still carry the binding.
          const chat = fresh(conn.id)?.chats?.[chatKey]
          if (chat?.target?.botId === entry.bot.id) {
            delete chat.target
            delete chat.botName
            delete chat.auto
          }
          await rt.save().catch(error => rt.warn('ds-bot: the chat of the deleted chat Bot "%s" was not saved: %s', line.bot, error?.message ?? error))
          deleted.push(line)
        }
      }
      return { deleted }
    })().finally(() => { cleaning = undefined })
    return cleaning
  }
  // The last deletions, newest first, from the log written before each one.
  const idleBotLog = async (limit = 5) => {
    let raw
    try {
      raw = await readFile(idleLogFile, 'utf8')
    } catch {
      // No log: nothing was ever deleted.
      return []
    }
    const rows = []
    // A `failed` line follows the line of the deletion it undoes, so it comes first when reading backwards.
    const failed = new Set()
    for (const line of raw.split('\n').reverse()) {
      if (rows.length >= limit) break
      try {
        if (line.trim() === '') continue
        const row = JSON.parse(line)
        if (row.failed !== undefined) failed.add(row.botId)
        else if (!failed.has(row.botId)) rows.push(row)
      } catch {
        // A partial line does not invalidate earlier entries.
        continue
      }
    }
    return rows
  }
  // The days every connection waits, 0 for never; the connections of one platform when it is named.
  const setIdleDays = async (days, platform) => {
    const value = cleanIdleDays(days)
    const picked = Object.values(connections()).filter(conn => platform === undefined || conn.platform === platform)
    if (picked.length === 0) throw new Error(platform === undefined ? 'There is no chat app connection yet' : `There is no ${platform} connection`)
    for (const conn of picked) conn.idleBotDays = value
    await rt.save()
    return picked.map(conn => ({ connection: conn.id, platform: conn.platform, idleBotDays: value }))
  }

  // Where the adapter can list the chats its bot is in (`chats()` on its handle), each
  // is registered with a Bot of its own before anyone writes: when the connection turns
  // ready, every CHAT_SYNC_MS while it stays ready, and when the platform reports a chat
  // the bot joined (`onChat`). Only a chat not yet known gets a Bot here, so a chat
  // whose Bot was deleted is left alone until it writes; a known chat only follows its
  // name. Runs for one connection follow one another, and so do the Bots they make.
  const registerChats = (id, list) => {
    const runner = runners.get(id)
    if (runner === undefined) return Promise.resolve()
    runner.chatWork = (runner.chatWork ?? Promise.resolve()).then(async () => {
      for (const item of await list(runner)) {
        const conn = fresh(id)
        if (conn === undefined || runners.get(id) !== runner) return
        conn.chats ??= {}
        const chat = conn.chats[item.key]
        if (chat === undefined) {
          const added = conn.chats[item.key] = newChat(conn, { kind: item.kind, title: item.title })
          await rt.save()
          await ensureChatBot(conn, item.key, added)
        } else if (item.title && chat.title !== item.title) {
          chat.title = item.title
          await followChatName(conn, item.key, chat)
          await rt.save()
        }
      }
    }).catch(error => rt.warn('ds-bot: im chats of %s not registered: %s', fresh(id)?.platform ?? id, error?.message ?? error))
    return runner.chatWork
  }
  // The list is read a tick after it is asked for: an adapter that reports ready
  // while it connects has its handle by then.
  const syncChats = id => registerChats(id, async (runner) => {
    if (typeof runner.handle?.chats !== 'function') return []
    try {
      return await runner.handle.chats()
    } catch (error) {
      // Said once per connect: an app that may not read its chat list fails the same way
      // every time, and its chats are still registered as they write.
      if (runner.chatListWarned !== true) {
        runner.chatListWarned = true
        rt.warn('ds-bot: im %s chat list could not be read: %s', fresh(id)?.platform ?? id, rt.redactSecrets(String(error?.message ?? error)).slice(0, 300))
      }
      return []
    }
  })

  // One card this chat was sent and has not answered yet. A button names its own
  // card, so it must never fall through to a newer card of the same kind.
  const openCard = (conn, chatKey, cardKey) => {
    const entries = runtimes.get(conn.id)?.data?.cards[cardKey]
    const entry = entries?.find(item => item.chatKey === chatKey && item.answer === undefined)
    return entry === undefined ? undefined : { cardKey, entry }
  }
  const questionById = (id) => {
    for (const [sessionId, question] of Object.entries(state.questions ?? {})) {
      if (question.id === id) return { sessionId, question }
    }
    return undefined
  }
  // 'answered': the answer continued the turn the chat claimed. 'stale': the card was
  // gone and only the stale text was sent, so this chat claims nothing. false: the pick
  // was not an answer to this card at all.
  const answerQuestionCard = async (conn, chat, cardKey, labels, senderId) => {
    const held = openCard(conn, chat.key, cardKey)
    if (held === undefined) return false
    const found = questionById(held.cardKey.slice(2))
    if (found === undefined) {
      await sendCardReply(conn, chat, text('stale'))
      return 'stale'
    }
    const valid = labels.filter(label => (found.question.options ?? []).some(option => option.label === label))
    if (valid.length === 0) return false
    const requestId = `im:${conn.platform}:${randomUUID()}`
    rememberRequest(requestId, conn, chat.key, senderId, chat.reply)
    try {
      await rt.answerQuestion(found.sessionId, found.question.id, { selected: valid }, requestId)
      await settleCard(conn.id, held.cardKey, valid.join(', '))
      await settledEdits(conn)
    } catch (error) {
      requests.delete(requestId)
      if (error?.code === 'bot/stale') {
        await settleCard(conn.id, held.cardKey, text('answered'))
        await sendCardReply(conn, chat, text('stale'))
        await settledEdits(conn)
        return 'stale'
      }
      throw error
    }
    return 'answered'
  }
  const answerApprovalCard = async (conn, chat, cardKey, choice) => {
    const held = openCard(conn, chat.key, cardKey)
    if (held === undefined) return false
    try {
      rt.answerApproval(held.cardKey.slice(2), choice)
      await settleCard(conn.id, held.cardKey, choice === 'allow' ? text('allow') : text('reject'))
      await settledEdits(conn)
    } catch (error) {
      if (error?.code === 'bot/stale') {
        await sendCardReply(conn, chat, text('stale'))
        return 'stale'
      }
      throw error
    }
    return 'answered'
  }
  const sendCardReply = async (conn, chat, body) => sendText(conn, { key: chat.key, kind: chat.kind, title: chat.title, reply: chat.reply }, body)

  // The chat's newest still-open card, questions and approvals together: a bare
  // number answers whatever arrived last, not always a question.
  const newestOpenCard = (conn, chatKey) => {
    const data = runtimes.get(conn.id)?.data
    if (data === undefined) return undefined
    for (const [cardKey, entries] of Object.entries(data.cards).reverse()) {
      if (!cardKey.startsWith('q:') && !cardKey.startsWith('a:')) continue
      const entry = entries.find(item => item.chatKey === chatKey && item.answer === undefined)
      if (entry !== undefined) return { cardKey, entry }
    }
    return undefined
  }

  // `working` is the message's working reaction while it is being admitted: `onMessage`
  // takes it off again unless the message reached the Bot.
  const handleMessage = (conn, working) => async (msg) => {
    msg.signal?.throwIfAborted()
    if (!mayTalk(conn, msg.chat.kind, msg.sender.id)) {
      // Someone tried to use the chat's Bot: its chat is not idle (see idle-bots.js).
      if (conn.chats?.[msg.chat.key] !== undefined) conn.chats[msg.chat.key].seenAt = Date.now()
      if (!requested(conn, msg)) return
      await rt.save()
      await sendText(conn, msg.chat, text('requested'))
      return
    }
    conn.chats ??= {}
    const group = msg.chat.kind === 'group'
    // A message in a group that did not @ the Bot reaches it only where the group reads every
    // message; the Bot may then stay silent, so nothing is said back on the Bot's behalf.
    const addressed = !group || msg.mentioned === true
    if (!addressed && !readsEveryMessage(conn.chats[msg.chat.key], msg)) return
    // Someone off the allowlist who @-mentions the Bot in a group is answered by the Bot and,
    // unless groups are open to everyone, listed under Waiting for approval, so the owner can
    // add them to the allowlist.
    if (group && msg.mentioned === true && !paired(conn, msg.sender.id) && sceneOf(conn, 'group').who !== 'everyone'
      && requested(conn, msg)) await rt.save()
    if (conn.chats[msg.chat.key] === undefined) {
      conn.chats[msg.chat.key] = newChat(conn, { kind: msg.chat.kind, title: msg.chat.title })
      await rt.save()
    }
    let body = String(msg.text ?? '').trim()
    const chat = conn.chats[msg.chat.key]
    // Kept in memory and written with the next save; a message that starts a turn also
    // leaves a Session behind, which keeps the chat's Bot from being cleaned up.
    chat.seenAt = Date.now()
    // Where a dsh-im chat can be written to unprompted, for im_send and cards.
    if (msg.chat.route !== undefined && JSON.stringify(chat.route) !== JSON.stringify(msg.chat.route)) {
      chat.route = msg.chat.route
      await rt.save()
    }
    // The person in a private chat, so the connection's Bot can still find the owner's.
    if (msg.chat.kind === 'direct' && chat.kind === 'direct' && msg.sender.id !== undefined && chat.personId !== msg.sender.id) {
      chat.personId = msg.sender.id
      await rt.save()
    }
    // A lookup that returns an ID must preserve the display name already on record.
    const hasDisplayName = msg.chat.title && msg.chat.title !== msg.chat.key && !ID_NAME.test(msg.chat.title)
    if (hasDisplayName && chat.title !== msg.chat.title) {
      chat.title = msg.chat.title
      await followChatName(conn, msg.chat.key, chat)
      await rt.save()
    }
    await ensureChatBot(conn, msg.chat.key, chat, msg.sender.name)
    const binding = bindingOf(conn, msg.chat.key)
    msg.signal?.throwIfAborted()
    const target = resolveTarget(conn, chat)
    if (/^\/start(?:@\S+)?\s*$/.test(body)) {
      const name = target === undefined ? undefined : targetName(conn, target)
      await sendText(conn, msg.chat, name === undefined ? text(msg.chat.kind === 'group' ? 'unboundGroup' : 'unbound') : text('greeting', { name }))
      return
    }
    const command = /^\/(?:stop|new)(?:@\S+)?\s*$/.test(body)
    if (command && !canCommand(conn, msg.chat.kind, msg.sender.id)) {
      await sendText(conn, msg.chat, text('noCommands'))
      return
    }
    if (/^\/stop(?:@\S+)?\s*$/.test(body)) {
      if (target === undefined) {
        await sendText(conn, msg.chat, text(msg.chat.kind === 'group' ? 'unboundGroup' : 'unbound'))
        return
      }
      const stopped = target.botId !== undefined ? await rt.stopChat(target.botId) : await rt.stopRoomWork(target.roomId)
      await sendText(conn, msg.chat, text(stopped ? 'stopped' : 'idle'))
      return
    }
    // A fresh part of the Bot's own chat: the earlier talk stays in Muse, out of context.
    if (/^\/new(?:@\S+)?\s*$/.test(body)) {
      if (target === undefined) {
        await sendText(conn, msg.chat, text(msg.chat.kind === 'group' ? 'unboundGroup' : 'unbound'))
        return
      }
      if (target.botId === undefined) {
        await sendText(conn, msg.chat, text('newGroup'))
        return
      }
      const started = await rt.newPart(rt.chatOf(target.botId)).then(() => true, () => false)
      await sendText(conn, msg.chat, text(started ? 'newChat' : 'newBusy'))
      return
    }
    // A bare number answers a card directly, without the Bot; from someone a group's
    // allowlist does not name it is an ordinary message the Bot weighs like any other.
    if (NUMBERS.test(body) && approved(conn, msg.chat.kind, msg.sender.id)) {
      const picked = body.trim().split(/\s+/).map(Number)
      const held = newestOpenCard(conn, msg.chat.key)
      // Anything that does not clearly answer the newest open card — a stale
      // source, an out-of-range pick, several picks on a single choice — is a
      // normal message for the Bot, never swallowed and never 'stale'.
      if (held !== undefined && held.cardKey.startsWith('q:')) {
        const found = questionById(held.cardKey.slice(2))
        if (found !== undefined) {
          const options = found.question.options ?? []
          const inRange = picked.length > 0 && (found.question.multiSelect === true || picked.length === 1)
            && picked.every(index => options[index - 1] !== undefined)
          if (inRange) {
            const answered = await answerQuestionCard(conn, msg.chat, held.cardKey, picked.map(index => options[index - 1].label), msg.sender.id)
            if (answered !== false) return
          }
        }
      } else if (held !== undefined && held.cardKey.startsWith('a:')
        && picked.length === 1 && (picked[0] === 1 || picked[0] === 2)
        && rt.approvalsView().some(entry => `a:${entry.id}` === held.cardKey)) {
        if (!canCommand(conn, msg.chat.kind, msg.sender.id)) {
          await sendText(conn, msg.chat, text('noCommands'))
          return
        }
        const answered = await answerApprovalCard(conn, msg.chat, held.cardKey, picked[0] === 1 ? 'allow' : 'reject')
        if (answered === 'answered') claimChat(conn, msg.chat, msg.sender.id)
        if (answered !== false) return
      }
    }
    // What the connection itself says back (unbound, unreadable) goes only to a message that
    // @-mentioned the Bot or came in a private chat.
    const notify = addressed ? key => sendText(conn, msg.chat, text(key)) : async () => {}
    if (target === undefined) {
      await notify(group ? 'unboundGroup' : 'unbound')
      return
    }
    // From here the message is for the Bot, a group's relay turn excepted (it ends while the
    // members keep working): the reaction shows while a voice message or file is read too.
    // A group message that did not @ the Bot gets none, since the Bot may pass on it.
    if (target.botId !== undefined && addressed) working.mark = markWorking(conn, msg)
    if (msg.voice !== undefined) {
      try {
        body = (await msg.voice?.transcribe())?.trim() ?? ''
      } catch {
        rt.warn('ds-bot: Feishu speech transcription failed')
      }
      msg.signal?.throwIfAborted()
      if (body === '') {
        await notify('feishuVoiceUnavailable')
        return
      }
      // A slow speech service must not admit a message against a stale binding.
      const current = fresh(conn.id)
      if (!current || !mayTalk(current, msg.chat.kind, msg.sender.id)
        || bindingOf(current, msg.chat.key) !== binding) return
    }
    const sessionId = target.botId ?? target.roomId
    // The receipt has to sit on the Session that takes the message. A group's own
    // Session moves on to a fresh part (`room.sessionId`) while `room.id` stays the
    // first one, so uploading under the id leaves the receipt on a Session the
    // message never reaches and DSH drops the file (#1121).
    const uploadTo = target.botId !== undefined
      ? rt.chatOf(target.botId)
      : rt.sessionOfRoom(rt.roomOf(target.roomId))
    // dsh-im attachments load only for a message that is admitted.
    let images = msg.images ?? []
    let files = msg.files ?? []
    if (typeof msg.attachments === 'function') {
      const loaded = await msg.attachments()
      msg.signal?.throwIfAborted()
      images = [...images, ...loaded.images]
      files = [...files, ...loaded.files]
      if (loaded.skipped.length > 0) await notify('noFile')
    }
    const content = []
    if (body !== '') content.push({ type: 'text', text: body })
    for (const image of images) content.push({ type: 'image', mediaType: image.mediaType, data: image.data })
    const savedImages = await saveInboundImages(target, images)
    if (savedImages.length > 0) content.push({ type: 'text', text: `The picture${savedImages.length === 1 ? ' is' : 's are'} also saved in your folder, where a file tool can open ${savedImages.length === 1 ? 'it' : 'them'}: ${savedImages.join(', ')}` })
    const env = await envFor(conn)
    for (const file of files) {
      try {
        const receiptId = await env.uploadFile(uploadTo, file)
        content.push({ type: 'file', receiptId })
      } catch {
        await notify('noFile')
      }
    }
    if (content.length === 0) {
      // An adapter names the kind of message it could not read, so the person is told
      // once instead of getting no answer; a failed download or upload was answered above.
      if (msg.unsupported !== undefined) {
        rt.warn('ds-bot: im %s %s message not read: %s', conn.platform, msg.chat.kind, msg.unsupported)
        await notify('unreadable')
      }
      return
    }
    if (group) {
      const label = groupLabel(conn, chat, msg)
      if (content[0].type === 'text') content[0] = { type: 'text', text: `${label}\n${content[0].text}` }
      else content.unshift({ type: 'text', text: label })
    }
    const requestId = msg.requestId ?? `im:${conn.platform}:${randomUUID()}`
    // The turn this starts belongs to this chat: its replies go back here and nowhere else.
    msg.signal?.throwIfAborted()
    // Progress cards and spoken replies only for a message that @-mentioned the Bot or came privately.
    rememberRequest(requestId, conn, msg.chat.key, msg.sender.id, msg.chat.reply,
      addressed && target.botId !== undefined && (msg.stepPushMode || msg.voice) ? { mode: msg.stepPushMode, voice: msg.voice } : undefined,
      working.mark)
    working.handedOver = true
    try {
      await rt.sendUser({ sessionId, content, requestId })
    } catch (error) {
      requests.delete(requestId)
      working.handedOver = false
      throw error
    }
  }
  // Feedback e326b849: a picture a person sent reached the Bot only as an attachment reference with no file path, and
  // the cache names its files by another hash, so the Bot could not open it with a file tool (to edit it, or to hand it
  // to a reviewer). Each picture is also kept in the folder the Bot works in, under `收到的图片`, and the message says
  // where. A picture that cannot be written is left out of the note; the message itself is never held back for it.
  const IMAGE_EXTENSIONS = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp' }
  const saveInboundImages = async (target, images) => {
    const folder = rt.workDirOf({ botId: target.botId, roomId: target.roomId }) ?? rt.teamFolder?.() ?? rt.defaultTeamFolder?.()
    if (!folder || images.length === 0) return []
    const saved = []
    const stamp = new Date().toISOString().slice(0, 19).replace(/[-:]/gu, '').replace('T', '-')
    for (const image of images) {
      try {
        const bytes = Buffer.from(image.data, 'base64')
        const extension = IMAGE_EXTENSIONS[image.mediaType] ?? 'img'
        const directory = join(folder, '收到的图片')
        await mkdir(directory, { recursive: true })
        const path = join(directory, `${stamp}-${createHash('sha256').update(bytes).digest('hex').slice(0, 8)}.${extension}`)
        await writeFile(path, bytes)
        saved.push(path)
      } catch (error) {
        rt.warn('ds-bot: a received picture could not be saved in the Bot\'s folder: %s', error?.message ?? error)
      }
    }
    return saved
  }
  const onMessage = (conn) => async (msg) => {
    const working = { mark: undefined, handedOver: false }
    try {
      await handleMessage(conn, working)(msg)
    } finally {
      // A message that never started a turn (nothing readable, an unavailable voice message, a
      // stale binding, a failed hand-over) has nothing to end the mark, so it comes off here.
      if (!working.handedOver) void working.mark?.clear()
    }
  }

  const onAction = (conn) => async (action) => {
    // A platform may not say what kind of chat a button was pressed in; the recorded chat does.
    const kind = conn.chats?.[action.chat.key]?.kind ?? action.chat.kind
    // A button answers its card without the Bot, so in a group only the allowlist may press one.
    if (!approved(conn, kind, action.sender.id)) return
    const data = String(action.data ?? '')
    const chat = { key: action.chat.key, kind: action.chat.kind, title: action.chat.title }
    // Button data is `<kind>:<id>:<choice>`; the id is everything between the
    // first and the last colon, so an id with a colon in it still parses.
    const cut = data.lastIndexOf(':')
    const cardKey = data.slice(0, cut)
    const choice = data.slice(cut + 1)
    if (data.startsWith('q:') && cut > 2) {
      const found = questionById(cardKey.slice(2))
      const label = found?.question.options?.[Number(choice)]?.label
      if (label === undefined) {
        await sendCardReply(conn, chat, text('stale'))
        return
      }
      const answered = await answerQuestionCard(conn, chat, cardKey, [label], action.sender.id)
      if (answered === false) await sendCardReply(conn, chat, text('stale'))
      return
    }
    if (data.startsWith('a:') && cut > 2) {
      if (!canCommand(conn, kind, action.sender.id)) {
        await sendCardReply(conn, chat, text('noCommands'))
        return
      }
      if (choice === 'allow' || choice === 'reject') {
        const answered = await answerApprovalCard(conn, chat, cardKey, choice)
        if (answered === 'answered') claimChat(conn, chat, action.sender.id)
        else if (answered === false) await sendCardReply(conn, chat, text('stale'))
      }
    }
  }

  // ------------------------------------------------------------------ cards
  const cardText = {
    question: (bot, question) => {
      const options = (question.options ?? []).map((option, index) => `${index + 1}. ${option.label}${option.description ? ` — ${option.description}` : ''}`).join('\n')
      const hint = question.multiSelect === true ? text('numbersMulti') : text('numbers')
      return `${text('question', { bot })}${question.question}${question.detail ? `\n${question.detail}` : ''}\n${options}\n(${hint})`
    },
    approval: (bot, entry) => `${text('approval', { bot })}${entry.tool}${entry.reason ? ` — ${entry.reason}` : ''}${entry.detail?.text ? `\n${entry.detail.text}` : ''}${entry.detail?.code ? `\n${entry.detail.code}` : ''}`,
  }
  const cardButtons = {
    question: (question) => (question.multiSelect === true ? undefined : (question.options ?? []).map((option, index) => ({ data: `q:${question.id}:${index}`, label: option.label }))),
    approval: (id) => [{ data: `a:${id}:allow`, label: text('allow') }, { data: `a:${id}:reject`, label: text('reject') }],
  }

  const sendCard = async (conn, cardKey, targets, body, buttons, { allowed, delivered } = {}) => {
    const data = await cardsOf(conn.id)
    if (!runners.has(conn.id)) return
    const entries = data.cards[cardKey] ??= []
    const recorded = new Set(entries.map(entry => entry.chatKey))
    const pending = targets.filter(({ chatKey }) => !recorded.has(chatKey))
    if (pending.length === 0) return
    // Reserve pending chats synchronously before enqueueing so concurrent diffs cannot double-send.
    for (const { chatKey } of pending) entries.push({ chatKey, messageId: undefined, text: body })
    scheduleWrite(conn.id)
    for (const { chatKey, chat } of pending) {
      enqueue(conn, chatKey, {
        chat: { key: chatKey, kind: chat.kind, title: chat.title, reply: chat.reply },
        text: body,
        buttons,
        ...(allowed ? { allowed } : {}),
        after: (sent) => {
          delivered?.()
          void markCard(conn.id, cardKey, chatKey, sent?.messageId, body)
        },
        onDrop: () => unmarkCard(conn.id, cardKey, chatKey),
      })
    }
  }

  const diffCards = async () => {
    if (rt.readOnly() !== undefined) return
    for (const conn of Object.values(connections())) {
      const runner = runners.get(conn.id)
      if (runner === undefined) continue
      await cardsOf(conn.id)
      // Questions: one card per open question id, on the connection whose chat asked.
      for (const [sessionId, question] of Object.entries(state.questions ?? {})) {
        const cardKey = `q:${question.id}`
        const botId = rt.chatOwners.get(sessionId) ?? rt.pastOwners.get(sessionId)?.botId
        const bot = rt.botOf(botId)
        if (bot === undefined || withheldQuestions.has(question.id) || sentQuestions.has(question.id)) continue
        // A card follows its own turn: only the chat that asked for it gets one.
        const origin = originOf(sessionId)
        if (origin === undefined || origin.conn.id !== conn.id) continue
        const buttons = supportsButtons(conn) ? cardButtons.question(question) : undefined
        const saved = origins.get(sessionId)
        const allowed = () => state.questions?.[sessionId]?.id === question.id
          && !withheldQuestions.has(question.id) && resolveOrigin(saved) !== undefined
          && (!origins.has(sessionId) || sameRoute(saved, origins.get(sessionId)))
        await sendCard(conn, cardKey, [{ chatKey: origin.chatKey, chat: origin.chat }], cardText.question(bot.name, question), buttons, {
          allowed,
          delivered: () => {
            if (state.questions?.[sessionId]?.id === question.id) sentQuestions.add(question.id)
          },
        })
      }
      // Approvals: one card per open approval id, resent to chats whose earlier send dropped.
      // Muse: a money card is answered only in the owner's own Muse (approvals.js), so no chat gets one.
      for (const entry of rt.approvalsView?.() ?? []) {
        if (entry.money === true) continue
        const cardKey = `a:${entry.id}`
        const bot = rt.botOf(entry.botId)
        const origin = originOf(entry.roomId !== undefined ? (rt.roomOf(entry.roomId)?.sessionId ?? entry.roomId) : chatOfBot(entry.botId))
        if (origin === undefined || origin.conn.id !== conn.id) continue
        const targets = [{ chatKey: origin.chatKey, chat: origin.chat }]
        const buttons = supportsButtons(conn) ? cardButtons.approval(entry.id) : undefined
        await sendCard(conn, cardKey, targets, cardText.approval(bot?.name ?? '?', entry), buttons)
      }
      // Secret requests: text only — the key is typed on the computer or phone.
      for (const [botId, list] of Object.entries(state.secretRequests ?? {})) {
        const bot = rt.botOf(botId)
        if (bot === undefined) continue
        for (const request of list) {
          const cardKey = `s:${request.id}`
          if (request.status !== 'pending') continue
          const origin = originOf(chatOfBot(botId))
          if (origin === undefined || origin.conn.id !== conn.id) continue
          // A connection's key is named as the user knows it, never by the card's internal name.
          const said = request.kind === 'connection' || isJubianKeyName(request.name)
            ? text('secretAskConnection', { bot: bot.name, name: connectionKeyName(request.connection ?? 'jubian', langKey()) })
            : text('secretAsk', { bot: bot.name, name: request.name })
          await sendCard(conn, cardKey, [{ chatKey: origin.chatKey, chat: origin.chat }], said)
        }
      }
      // Views awaiting a reply: text form only.
      for (const [sessionId, view] of Object.entries(state.views ?? {})) {
        const cardKey = `v:${view.id}`
        const botId = rt.chatOwners.get(sessionId)
        const bot = rt.botOf(botId)
        if (bot === undefined) continue
        const origin = originOf(sessionId)
        if (origin === undefined || origin.conn.id !== conn.id) continue
        const form = viewCardText({ title: view.title, view: view.view })
        await sendCard(conn, cardKey, [{ chatKey: origin.chatKey, chat: origin.chat }], `${text('viewShow', { bot: bot.name })}${form !== '' ? `\n${form}` : view.title ? `\n${view.title}` : ''}`)
      }
    }
  }

  // Buttons drop and the answer shows wherever the card was settled.
  const settledEdits = async (conn) => {
    const runner = runners.get(conn.id)
    const data = runtimes.get(conn.id)?.data
    if (runner?.handle.edit === undefined || data === undefined) return
    for (const entries of Object.values(data.cards)) {
      for (const entry of entries) {
        if (entry.answer === undefined || entry.messageId === undefined || entry.edited === true) continue
        const chat = conn.chats?.[entry.chatKey]
        if (chat === undefined) continue
        entry.edited = true
        const body = entry.text !== undefined ? `${entry.text}\n— ${entry.answer}` : `(${text('answered')})`
        runner.handle.edit({ key: entry.chatKey, kind: chat.kind, title: chat.title }, entry.messageId, { text: body }).catch(() => {})
        scheduleWrite(conn.id)
      }
    }
  }
  // A card answered on the computer leaves the state; its IM copy settles too.
  const settleGone = async () => {
    for (const conn of Object.values(connections())) {
      const data = runtimes.get(conn.id)?.data
      if (data === undefined) continue
      let touched = false
      const openIds = new Set(Object.values(state.questions ?? {}).map(question => `q:${question.id}`))
      const openSecret = new Set(Object.values(state.secretRequests ?? {}).flat().filter(entry => entry.status === 'pending').map(entry => `s:${entry.id}`))
      const openViews = new Set(Object.values(state.views ?? {}).map(view => `v:${view.id}`))
      const openCard = cardKey => cardKey.startsWith('q:') ? openIds.has(cardKey)
        : cardKey.startsWith('a:') ? rt.approvalsView().some(entry => `a:${entry.id}` === cardKey)
          : cardKey.startsWith('s:') ? openSecret.has(cardKey)
            : cardKey.startsWith('v:') ? openViews.has(cardKey) : false
      for (const [cardKey, entries] of Object.entries(data.cards)) {
        if (openCard(cardKey)) continue
        for (const entry of entries) {
          if (entry.answer === undefined) {
            entry.answer = text('answered')
            touched = true
          }
        }
      }
      if (touched) {
        scheduleWrite(conn.id)
        await settledEdits(conn)
      }
      // A card whose source is gone stays only until its copies are settled and
      // edited where the platform can edit; keeping it forever grows the file.
      const editable = runners.get(conn.id)?.handle?.edit !== undefined
      let pruned = false
      for (const [cardKey, entries] of Object.entries(data.cards)) {
        if (openCard(cardKey)) continue
        const droppable = entries.length === 0 || entries.every(entry => entry.answer !== undefined
          && (entry.edited === true || entry.messageId === undefined || !editable || conn.chats?.[entry.chatKey] === undefined))
        if (droppable) {
          delete data.cards[cardKey]
          pruned = true
        }
      }
      if (pruned) scheduleWrite(conn.id)
    }
  }

  // ---------------------------------------------------------------- lifecycle
  // `state.im.connections` is replaced wholesale when a save is adopted, so anything
  // bound at connect time looks the connection up again by id instead of keeping it.
  const fresh = id => connections()[id]
  const onStatus = (id) => (next) => {
    if (fresh(id) === undefined) return
    setStatus(id, { state: next.state, error: next.error, at: Date.now() })
    if (next.state === 'ready') {
      const runner = runners.get(id)
      if (runner !== undefined) runner.chatListWarned = false
      void syncChats(id)
    }
    const conn = fresh(id)
    if (conn !== undefined && next.account !== undefined && (conn.account?.id !== next.account.id || conn.account?.name !== next.account.name)) {
      conn.account = next.account
      void rt.save().catch(() => {})
    }
  }

  const busyOf = (target) => {
    if (target?.botId !== undefined) return rt.live.get(rt.chatOf(target.botId))?.turn !== undefined
    if (target?.roomId !== undefined) return (rt.roomWorkView?.()[target.roomId] ?? []).length > 0
    return false
  }

  const start = async (conn) => {
    const adapter = adapters[conn.platform]
    const legacyBot = linkOf(conn)
    if ((adapter === undefined && legacyBot === undefined) || runners.has(conn.id)) return
    const platform = imPlatform(conn.platform)
    if (legacyBot === undefined && platform?.ws === true && globalThis.WebSocket === undefined) {
      setStatus(conn.id, { state: 'error', error: 'This dsh runs on a Node without WebSocket', at: Date.now() })
      return
    }
    // The slot is reserved before the async work: a concurrent sync cannot
    // start a second adapter for the same connection.
    const runner = { handle: undefined, queues: new Map(), typing: undefined,
      legacyService: legacyBot === undefined ? undefined : dshIm,
      controller: legacyBot === undefined ? undefined : new AbortController() }
    runners.set(conn.id, runner)
    setStatus(conn.id, { state: 'connecting', at: Date.now() })
    try {
      const env = await envFor(conn)
      if (runners.get(conn.id) !== runner || fresh(conn.id) === undefined) return
      const handlers = {
        onMessage: (msg) => {
          const current = fresh(conn.id)
          return current === undefined ? undefined : onMessage(current)(msg).catch(error => rt.warn('ds-bot: im message failed: %s', error))
        },
        onAction: (action) => {
          const current = fresh(conn.id)
          return current === undefined ? undefined : onAction(current)(action).catch(error => rt.warn('ds-bot: im action failed: %s', error))
        },
        onChat: chat => registerChats(conn.id, () => [chat]),
        onStatus: onStatus(conn.id),
      }
      let handle
      if (legacyBot === undefined) {
        handle = adapter.connect(fieldsOf(conn), env, handlers)
      } else if (!richFeishu(conn)) {
        handle = await connectDshIm(runner.legacyService, { botId: legacyBot, fingerprint: conn.dshIm?.fingerprint }, env, {
          onMessage: async (msg) => {
            const current = fresh(conn.id)
            if (current === undefined || runners.get(conn.id) !== runner || rt.readOnly() !== undefined) {
              throw new Error('The Muse IM connection is no longer active')
            }
            await onMessage(current)(msg)
          },
          onStatus: handlers.onStatus,
          routeOf: chatKey => fresh(conn.id)?.chats?.[chatKey]?.route,
        }, runner.controller.signal)
        // A link made in Settings pins the account it was made with.
        const current = fresh(conn.id)
        if (current?.dshIm !== undefined && current.dshIm.fingerprint === undefined && runners.get(conn.id) === runner) {
          current.dshIm = { ...current.dshIm, fingerprint: handle.fingerprint }
          await rt.save()
        }
      } else {
        handle = await connectDshImFeishu(runner.legacyService, legacyBot, conn, fieldsOf(conn), env, async msg => {
          const current = fresh(conn.id)
          if (current === undefined || runners.get(conn.id) !== runner || rt.readOnly() !== undefined) {
            throw new Error('The Muse IM connection is no longer active')
          }
          await onMessage(current)(msg)
        }, runner.controller.signal, async action => {
          const current = fresh(conn.id)
          if (current === undefined || runners.get(conn.id) !== runner || rt.readOnly() !== undefined) return
          await onAction(current)(action)
        })
      }
      // A stop() during connect took the slot back: undo the just-started
      // adapter instead of leaving it running unreachable.
      if (runners.get(conn.id) !== runner) {
        void Promise.resolve(handle?.stop?.()).catch(() => {})
        return
      }
      runner.handle = handle
      if (legacyBot !== undefined && richFeishu(conn)) handlers.onStatus({ state: 'ready' })
      for (const chatKey of runner.queues.keys()) void drain(conn, chatKey)
      if (typeof runner.handle?.typing === 'function') {
        runner.typing = setInterval(() => {
          for (const { chatKey, chat, target } of targetsOf(fresh(conn.id) ?? conn)) {
            if (target !== undefined && busyOf(target)) void runner.handle.typing({ key: chat.key ?? chatKey, kind: chat.kind, title: chat.title }).catch?.(() => {})
          }
        }, TYPING_MS)
        runner.typing.unref?.()
      }
      if (typeof runner.handle?.chats === 'function') {
        runner.chatTimer = setInterval(() => {
          if (statuses.get(conn.id)?.state === 'ready') void syncChats(conn.id)
        }, CHAT_SYNC_MS)
        runner.chatTimer.unref?.()
      }
      await diffCards()
    } catch (error) {
      if (runners.get(conn.id) === runner) {
        await stop(conn.id)
        setStatus(conn.id, { state: 'error', error: String(error?.message ?? error).slice(0, 300), at: Date.now() })
      }
    }
  }
  const closePending = new Map()
  const stop = async (id, { removing = false } = {}) => {
    const runner = runners.get(id)
    runners.delete(id)
    if (runner === undefined) {
      if (removing && closePending.has(id)) {
        await closePending.get(id).stop()
        closePending.delete(id)
      }
      sendStatuses.delete(id)
      if (statuses.get(id)?.state !== 'error') setStatus(id, { state: 'off', at: Date.now() })
      return
    }
    runner.stopped = true
    runner.controller?.abort()
    if (runner.typing !== undefined) clearInterval(runner.typing)
    if (runner.chatTimer !== undefined) clearInterval(runner.chatTimer)
    const dropOnly = stopped || connections()[id] === undefined
    if (dropOnly) {
      sendStatuses.delete(id)
    } else {
      const failed = failedSends.get(id)
      const byChat = sendStatuses.get(id)
      if (byChat !== undefined) {
        for (const chatKey of byChat.keys()) {
          if ((failed?.get(chatKey)?.length ?? 0) === 0) byChat.delete(chatKey)
        }
        if (byChat.size === 0) sendStatuses.delete(id)
      }
    }
    const dropped = []
    for (const [chatKey, queue] of runner.queues) {
      clearTimeout(queue.retry)
      queue.retry = undefined
      const rest = queue.jobs.splice(queue.sending ? 1 : 0)
      const pending = pendingSends.get(id)?.get(chatKey)
      if (!dropOnly && queue.sending && queue.stoppedSend === undefined) {
        let resolve
        const promise = new Promise((done) => { resolve = done })
        queue.stoppedSend = { firstRetained: rest[0], promise, resolve }
        setPendingSend(id, chatKey, queue.stoppedSend)
      }
      if (rest.length === 0) continue
      if (dropOnly) {
        for (const job of rest) dropped.push(Promise.resolve(job.onDrop?.()).catch(() => {}))
        continue
      }
      const prevError = sendStatuses.get(id)?.get(chatKey)?.error
      queue.firstRetained = rest[0]
      if (pending !== undefined) pending.firstRetained ??= rest[0]
      failedFor(id, chatKey).push(...rest)
      setSendStatus(id, chatKey, { state: 'error', error: prevError || 'Stopped before delivery' })
      for (const job of rest) job.observe?.({ state: 'failed', reason: 'Stopped before delivery' })
    }
    await Promise.all(dropped)
    if (removing && runner.handle?.stop) {
      closePending.set(id, runner.handle)
      await runner.handle.stop()
      closePending.delete(id)
    } else {
      await Promise.resolve(runner.handle?.stop?.()).catch(() => {})
    }
    if (statuses.get(id)?.state !== 'error') setStatus(id, { state: 'off', at: Date.now() })
  }

  // Syncs run one behind the other: endpoints, onSaved and the interval can all
  // fire while a sync is still starting an adapter, and they must see its
  // reserved slots rather than start a second adapter.
  let syncing = Promise.resolve()
  const sync = () => {
    const run = syncing.then(async () => {
      const conns = connections()
      for (const conn of Object.values(conns)) {
        const linked = linkOf(conn) !== undefined
        const wants = stopped !== true && (adapters[conn.platform] !== undefined || linked) && conn.enabled !== false
          && rt.readOnly() === undefined && hasSecrets(conn)
        const runner = runners.get(conn.id)
        if (runner !== undefined && (!wants || (linked && runner.legacyService !== dshIm))) await stop(conn.id)
        if (wants && fresh(conn.id) === conn && !runners.has(conn.id)) await start(conn)
      }
      // A removal owns its stop so a failure can surface on the request.
      for (const id of [...runners.keys()]) if (fresh(id) === undefined && !editing.has(id)) await stop(id)
      for (const id of [...statuses.keys()]) if (conns[id] === undefined) { statuses.delete(id); sendStatuses.delete(id) }
      for (const conn of Object.values(conns)) {
        if (conn.enabled === false || !runners.has(conn.id)) {
          if (statuses.get(conn.id)?.state !== 'error') setStatus(conn.id, { state: 'off', at: Date.now() })
        }
      }
      await diffCards()
      await refreshAvailable()
    })
    syncing = run.catch(() => {})
    return run
  }

  // dsh-im accounts a connection could take its messages from, for Settings → IM.
  let available = []
  let availableAt = 0
  const refreshAvailable = async () => {
    const service = dshIm
    if (service === undefined || typeof service.listBots !== 'function') {
      available = []
      return
    }
    if (Date.now() - availableAt < AVAILABLE_MS) return
    availableAt = Date.now()
    try {
      const taken = new Set(Object.values(connections()).map(linkOf).filter(Boolean))
      const next = []
      for (const entry of await service.listBots()) {
        if (taken.has(entry.botId)) continue
        const described = await service.describeBot(entry.botId).catch(() => undefined)
        if (!consumable(described)) continue
        next.push({ botId: entry.botId, channel: described.channel, name: described.account.name ?? entry.botId, connected: described.connected !== false })
      }
      if (dshIm === service) available = next
    } catch (error) {
      availableAt = 0
      rt.warn('ds-bot: dsh-im accounts could not be listed: %s', error?.message ?? error)
    }
  }

  let stopped = false
  const attach = (sub) => {
    const service = sub.dshIm
    sub.effect(() => {
      dshIm = service
      availableAt = 0
      void rt.load().then(() => sync()).catch(() => {})
      return () => {
        if (dshIm !== service) return
        dshIm = undefined
        available = []
        for (const conn of Object.values(connections())) if (linkOf(conn) !== undefined) runners.get(conn.id)?.controller?.abort()
        return sync()
      }
    }, 'ds-bot: dsh-im service')
  }
  if (typeof ctx.inject === 'function') ctx.inject(['dshIm'], attach)
  else if (ctx.get?.('dshIm') !== undefined) attach({ dshIm: ctx.get('dshIm'), effect: (...args) => ctx.effect(...args) })

  // ---------------------------------------------------------------- endpoints
  const secretName = (conn, key) => `IM_${conn.platform.toUpperCase()}_${conn.id.slice(3, 9).toUpperCase()}_${secretField(key)}`
  // Leave a durable, non-runnable cleanup record before touching a live
  // adapter, its credentials, or its runtime file. Publish only this id:
  // other accounts can change while the staged snapshot is being written.
  const pendingRemoval = id => rt.own(state.im?.pendingRemovals, id)
  const saveRemoval = (id, conn, before, after) => rt.save({
    required: true,
    stage() {
      if (!rt.ownsTeamLock() || rt.own(connections(), id) !== conn || pendingRemoval(id) !== before) {
        throw new HarnessError('The change did not happen. Try again', 'IM_CONNECTION_CHANGED')
      }
      const update = (im) => {
        delete im.connections[id]
        if (after !== undefined) (im.pendingRemovals ??= {})[id] = after
        else {
          delete im.pendingRemovals[id]
          if (Object.keys(im.pendingRemovals).length === 0) delete im.pendingRemovals
        }
      }
      const im = { ...state.im, connections: { ...connections() }, pendingRemovals: { ...state.im.pendingRemovals } }
      update(im)
      return { patch: { im }, commit: () => update(state.im) }
    },
  })
  const removeConnection = async (id) => {
    const conn = rt.own(connections(), id)
    const before = pendingRemoval(id)
    if (!/^im_[a-f0-9]{8}$/.test(id) || (conn ? conn.id !== id || before !== undefined : !before)) {
      throw new HarnessError('No such IM bot', 'IM_CONNECTION_NOT_FOUND')
    }
    const record = before ?? {
      platform: conn.platform,
      fields: Object.keys(conn.secrets ?? {}).filter(key => conn.secrets[key] === secretName(conn, key)),
      removedAt: Date.now(),
    }
    try {
      await saveRemoval(id, conn, before, record)
    } catch (cause) {
      throw new HarnessError('Could not save. Try again.', 'IM_REMOVE_SAVE_FAILED', { cause })
    }

    const checkOwner = () => {
      if (stopped || !rt.ownsTeamLock() || fresh(id) !== undefined || pendingRemoval(id) !== record) {
        throw new HarnessError('The change did not happen. Try again', 'IM_CONNECTION_CHANGED')
      }
    }
    try {
      checkOwner()
      await stop(id, { removing: true })
      statuses.delete(id)
      failedSends.delete(id)
      sendStatuses.delete(id)
      for (const entry of pendingSends.get(id)?.values() ?? []) entry.resolve()
      pendingSends.delete(id)
      const held = runtimes.get(id)
      clearTimeout(held?.timer)
      runtimes.delete(id)
      // An in-flight rename must finish before unlinking the runtime file.
      await held?.writing
      checkOwner()
      await rm(join(imDir, `${id}.json`), { force: true })
      for (const key of record.fields) {
        checkOwner()
        const name = secretName({ id, platform: record.platform }, key)
        if (Object.values(connections()).some(other => Object.values(other.secrets ?? {}).includes(name))) continue
        await rt.secretEndpoint('secret-delete', { name }, { removedAt: record.removedAt, checkOwner })
      }
      await saveRemoval(id, undefined, record, undefined)
    } catch (cause) {
      throw new HarnessError('IM bot removed. Retry local cleanup in Settings → IM.', 'IM_REMOVE_CLEANUP_PENDING', { cause })
    }
    return true
  }

  const cleanFields = (platform, fields, base = {}) => {
    const given = fields !== null && typeof fields === 'object' ? fields : {}
    const out = {}
    for (const field of platform.fields) {
      const value = given[field.key]
      if (field.options !== undefined) {
        out[field.key] = field.options.some(([id]) => id === value) ? value
          : (value === undefined && base[field.key] !== undefined ? base[field.key] : field.options[0][0])
      } else if (typeof value === 'string' && value.trim() !== '') {
        out[field.key] = value.trim()
      } else if (!field.secret) {
        if (value !== undefined && typeof value !== 'string') throw new Error(`${field.label} must be text`)
        out[field.key] = value === undefined && base[field.key] !== undefined ? base[field.key] : ''
      }
      // Missing secret fields are allowed only on update, where the saved one stays.
    }
    return out
  }

  const saveSecrets = async (conn, platform, fields) => {
    for (const field of platform.fields) {
      if (!field.secret || fields[field.key] === undefined) continue
      const name = conn.secrets[field.key] ?? secretName(conn, field.key)
      await rt.secretEndpoint('secret-set', { name, value: fields[field.key], purpose: `${platform.name} IM bot`, scope: [] })
      conn.secrets[field.key] = name
    }
  }

  const viewOf = (conn) => ({
    id: conn.id,
    platform: conn.platform,
    account: conn.account ?? null,
    botId: conn.botId ?? null,
    settings: conn.settings ?? {},
    secrets: Object.keys(conn.secrets ?? {}),
    enabled: conn.enabled !== false,
    paired: conn.paired ?? [],
    requests: conn.requests ?? [],
    chatBots: conn.chatBots !== false,
    idleBotDays: idleDaysOf(conn),
    access: { direct: sceneOf(conn, 'direct'), group: sceneOf(conn, 'group') },
    chats: Object.fromEntries(Object.entries(conn.chats ?? {}).map(([key, chat]) => [key, { ...chat }])),
    createdAt: conn.createdAt,
    ...(linkOf(conn) !== undefined ? { dshImBotId: linkOf(conn) } : {}),
  })

  const endpoints = {
    async 'im-add'(body) {
      const platform = imPlatform(String(body.platform ?? ''))
      if (platform === undefined || adapters[platform.id] === undefined) throw new Error('This platform is not available yet')
      const bot = rt.botOf(String(body.botId ?? ''))
      if (bot === undefined) throw new Error('Choose a Bot first')
      if (platform.login === 'qr') throw new Error('This platform signs in by scanning a code; not available yet')
      const fields = cleanFields(platform, body.fields)
      for (const field of platform.fields) {
        if (!field.options && (fields[field.key] === undefined || String(fields[field.key]).trim() === '')) throw new Error(`${field.label} is required`)
      }
      const env = await envFor({ id: 'im_check', platform: platform.id, settings: fields, secrets: {} }, { get: () => ({}), set: () => {} })
      const { account } = await checkAccount(platform, fields, env)
      const conn = {
        id: `im_${randomBytes(4).toString('hex')}`,
        platform: platform.id,
        account,
        botId: bot.id,
        settings: Object.fromEntries(platform.fields.filter(field => !field.secret).map(field => [field.key, fields[field.key]])),
        secrets: {},
        enabled: true,
        paired: [],
        requests: [],
        chats: {},
        createdAt: Date.now(),
      }
      await saveSecrets(conn, platform, fields)
      connections()[conn.id] = conn
      await rt.save()
      await sync()
      return viewOf(conn)
    },
    // Link a dsh-im account to a Bot: its chats reach Bots from now on, and the IM
    // plugin stops answering them through its own sessions.
    async 'im-link'(body) {
      const service = dshIm
      if (service === undefined) throw new Error('The IM plugin is not running')
      const dshImBotId = String(body.dshImBotId ?? '')
      if (!isDshImBotId(dshImBotId)) throw new Error('Choose an account')
      if (Object.values(connections()).some(conn => linkOf(conn) === dshImBotId)) throw new Error('This account is already connected')
      const bot = rt.botOf(String(body.botId ?? ''))
      if (bot === undefined) throw new Error('Choose a Bot first')
      const described = await service.describeBot(dshImBotId)
      if (!consumable(described)) throw new Error('Bots cannot use this account')
      const conn = {
        id: `im_${randomBytes(4).toString('hex')}`,
        platform: described.channel,
        account: { id: dshImBotId, name: described.account.name ?? dshImBotId },
        botId: bot.id,
        settings: {},
        secrets: {},
        enabled: true,
        paired: [],
        requests: [],
        chats: {},
        dshIm: { botId: dshImBotId, fingerprint: described.account.fingerprint },
        createdAt: Date.now(),
      }
      connections()[conn.id] = conn
      await rt.save()
      await sync()
      return viewOf(conn)
    },
    async 'im-update'(body) {
      const conn = connections()[String(body.id ?? '')]
      if (conn === undefined) throw new Error('No such IM bot')
      const platform = imPlatform(conn.platform)
      if (platform === undefined && linkOf(conn) === undefined) throw new Error('No such platform')
      if (body.fields !== undefined && (platform === undefined || (linkOf(conn) !== undefined && !richFeishu(conn)))) {
        throw new Error('This account is set up in the IM plugin')
      }
      if (body.botId !== undefined) {
        const bot = rt.botOf(String(body.botId))
        if (bot === undefined) throw new Error('Choose a Bot first')
        conn.botId = bot.id
      }
      if (body.enabled !== undefined) conn.enabled = body.enabled === true
      if (body.chatBots !== undefined) {
        // Private chats that answered through the connection's Bot keep doing so.
        if (body.chatBots === true && conn.chatBots === false) {
          for (const chat of Object.values(conn.chats ?? {})) if (chat.kind === 'direct' && chat.target === undefined) chat.manual = true
        }
        conn.chatBots = body.chatBots === true
      }
      if (body.idleBotDays !== undefined) conn.idleBotDays = cleanIdleDays(body.idleBotDays)
      if (body.access !== undefined) {
        const next = { direct: sceneOf(conn, 'direct'), group: sceneOf(conn, 'group') }
        for (const scene of ['direct', 'group']) {
          const given = body.access?.[scene]
          if (given === undefined) continue
          if (given.who !== undefined && !['paired', 'everyone'].includes(given.who)) throw new Error('Choose who may talk')
          if (given.commands !== undefined && !['all', 'owner'].includes(given.commands)) throw new Error('Choose who may use commands')
          next[scene] = { ...next[scene], ...(given.who === undefined ? {} : { who: given.who }), ...(given.commands === undefined ? {} : { commands: given.commands }) }
        }
        conn.access = next
      }
      if (body.fields !== undefined) {
        const fields = cleanFields(platform, body.fields, conn.settings)
        const env = await envFor(conn)
        const check = { ...fields }
        for (const field of platform.fields) {
          if (field.secret && check[field.key] === undefined) check[field.key] = rt.secretValue(conn.secrets[field.key])
        }
        const { account } = await checkAccount(platform, check, env)
        conn.account = account
        await saveSecrets(conn, platform, fields)
        for (const field of platform.fields) {
          if (!field.secret && fields[field.key] !== undefined) conn.settings[field.key] = fields[field.key]
        }
      }
      await rt.save()
      if (runners.has(conn.id)) await stop(conn.id)
      await sync()
      return viewOf(conn)
    },
    'im-remove': body => removeConnection(String(body.id ?? '')),
    async 'im-pair'(body) {
      const conn = connections()[String(body.id ?? '')]
      if (conn === undefined) throw new Error('No such IM bot')
      const at = (conn.requests ?? []).findIndex(entry => entry.id === String(body.senderId ?? ''))
      if (at === -1) throw new Error('This request is gone')
      const [request] = conn.requests.splice(at, 1)
      if (body.allow === true) {
        conn.paired = [...(conn.paired ?? []), { id: request.id, name: request.name, at: Date.now() }]
        conn.chats ??= {}
        conn.chats[request.chatKey] ??= newChat(conn, { kind: request.chatKind, title: request.chatKind === 'group' ? (request.chatTitle ?? request.name) : request.name, ...(request.chatKind === 'direct' ? { personId: request.id } : {}), ...(request.route !== undefined ? { route: request.route } : {}) })
        await rt.save()
        const chat = conn.chats[request.chatKey]
        await ensureChatBot(conn, request.chatKey, chat, request.name)
        const target = resolveTarget(conn, chat)
        const name = target === undefined ? undefined : targetName(conn, target)
        await sendTo(conn, request.chatKey, { key: request.chatKey, kind: request.chatKind, title: chat.title },
          name === undefined ? text(request.chatKind === 'group' ? 'unboundGroup' : 'unbound') : text('connected', { target: name }))
      } else {
        await rt.save()
      }
      return true
    },
    // One approved person's own command setting: true, false, or null to follow the chat kind's.
    async 'im-person'(body) {
      const conn = connections()[String(body.id ?? '')]
      if (conn === undefined) throw new Error('No such IM bot')
      const entry = (conn.paired ?? []).find(item => item.id === String(body.senderId ?? ''))
      if (entry === undefined) throw new Error('No such account')
      if (body.commands === null) delete entry.commands
      else if (typeof body.commands === 'boolean') entry.commands = body.commands
      else throw new Error('Choose whether this account may use commands')
      await rt.save()
      return true
    },
    async 'im-unpair'(body) {
      const conn = connections()[String(body.id ?? '')]
      if (conn === undefined) throw new Error('No such IM bot')
      conn.paired = (conn.paired ?? []).filter(entry => entry.id !== String(body.senderId ?? ''))
      await rt.save()
      return true
    },
    async 'im-chat'(body) {
      const conn = connections()[String(body.id ?? '')]
      if (conn === undefined) throw new Error('No such IM bot')
      const chat = conn.chats?.[String(body.chatKey ?? '')]
      if (chat === undefined) throw new Error('No such chat')
      if (body.remove === true) {
        delete conn.chats[String(body.chatKey ?? '')]
      } else if (body.responseMode !== undefined) {
        if (chat.kind !== 'group') throw new Error('Only a group has a reply mode')
        if (!GROUP_RESPONSE_MODES.has(body.responseMode)) throw new Error('Choose every message or only @ mentions')
        chat.responseMode = body.responseMode
      } else if (body.target === null || body.follow === true) {
        // No target, chosen by hand: chat Bots leave the chat alone (see `wantsOwnBot`), and
        // `botName` belongs to an automatic Bot the chat no longer has. `follow` sets a group
        // to the connection's Bot, as a private chat without a target always is.
        delete chat.target
        delete chat.botName
        chat.manual = true
        if (body.follow === true && chat.kind === 'group') chat.follow = true
        else delete chat.follow
      } else if (body.target !== undefined) {
        const target = body.target
        if (target.botId !== undefined && rt.botOf(target.botId) === undefined) throw new Error('Choose a Bot or a group')
        if (target.roomId !== undefined && rt.roomOf(target.roomId) === undefined) throw new Error('Choose a Bot or a group')
        chat.target = target.botId !== undefined ? { botId: String(target.botId) } : { roomId: String(target.roomId) }
        delete chat.manual
        delete chat.follow
      }
      await rt.save()
      return true
    },
    async 'im-retry'(body) {
      const conn = connections()[String(body.id ?? '')]
      if (conn === undefined) throw new Error('No such IM bot')
      if (statuses.get(conn.id)?.state !== 'ready') {
        if (runners.has(conn.id)) await stop(conn.id)
        await sync()
      }
      if (!runners.has(conn.id)) return true
      const chats = failedSends.get(conn.id)
      failedSends.delete(conn.id)
      const runner = runners.get(conn.id)
      for (const [chatKey, pending] of pendingSends.get(conn.id) ?? []) {
        pending.firstRetained = undefined
        pending.waiter = { conn, runner }
        setSendStatus(conn.id, chatKey, { state: 'retrying' })
      }
      for (const [chatKey, jobs] of chats ?? []) {
        setSendStatus(conn.id, chatKey, { state: 'retrying' })
        for (const job of jobs) enqueue(conn, chatKey, job)
      }
      for (const [chatKey, queue] of runner?.queues ?? []) {
        if (queue.retry === undefined || queue.draining || queue.jobs.length === 0) continue
        clearTimeout(queue.retry)
        queue.retry = undefined
        queue.jobs[0].attempts = 0
        setSendStatus(conn.id, chatKey, { state: 'retrying' })
        void drain(conn, chatKey)
      }
      return true
    },
    async 'im-login-start'(body) {
      const platform = imPlatform(String(body.platform ?? ''))
      const adapter = platform === undefined ? undefined : adapters[platform.id]
      if (platform === undefined || typeof adapter?.loginStart !== 'function') throw new Error('This platform has no QR login')
      const bot = rt.botOf(String(body.botId ?? ''))
      if (bot === undefined) throw new Error('Choose a Bot first')
      const env = await envFor({ id: 'im_login', platform: platform.id, settings: {}, secrets: {} }, { get: () => ({}), set: () => {} })
      const login = await adapter.loginStart(env)
      return { loginId: login.loginId, qr: login.qr, expiresAt: login.expiresAt, botId: bot.id }
    },
    async 'im-login-wait'(body) {
      const platform = imPlatform(String(body.platform ?? 'weixin'))
      const adapter = platform === undefined ? undefined : adapters[platform.id]
      if (platform === undefined || typeof adapter?.loginWait !== 'function') throw new Error('This platform has no QR login')
      const bot = rt.botOf(String(body.botId ?? ''))
      if (bot === undefined) throw new Error('Choose a Bot first')
      const env = await envFor({ id: 'im_login', platform: platform.id, settings: {}, secrets: {} }, { get: () => ({}), set: () => {} })
      const login = await adapter.loginWait(String(body.loginId ?? ''), env)
      if (login.status !== 'done') return { status: login.status }
      // Confirmed: create the connection with the platform credentials the
      // login returned, paired with the scanning owner — no review needed.
      const conn = {
        id: `im_${randomBytes(4).toString('hex')}`,
        platform: platform.id,
        account: login.connection.account,
        botId: bot.id,
        settings: login.connection.settings ?? {},
        secrets: {},
        enabled: true,
        paired: login.owner === undefined ? [] : [{ id: login.owner.id, name: login.owner.name, at: Date.now() }],
        requests: [],
        chats: login.owner === undefined ? {} : { [login.owner.id]: { kind: 'direct', title: login.owner.name, personId: login.owner.id, at: Date.now() } },
        createdAt: Date.now(),
      }
      for (const [key, value] of Object.entries(login.connection.secrets ?? {})) {
        const name = secretName(conn, key)
        await rt.secretEndpoint('secret-set', { name, value, purpose: `${platform.name} IM bot`, scope: [] })
        conn.secrets[key] = name
      }
      connections()[conn.id] = conn
      await rt.save()
      await sync()
      return { status: 'done', id: conn.id }
    },
  }

  // Serialize credential changes and removal for the same connection only.
  // A duplicate click joins the in-flight removal, never an automatic retry.
  const editing = new Map()
  const edit = (endpoint, body) => {
    const id = String(body.id ?? '')
    const previous = editing.get(id)
    if (endpoint === 'im-remove' && previous?.endpoint === endpoint) return previous.run
    const ready = previous ? previous.run.catch(() => {}) : Promise.resolve()
    const run = ready.then(() => endpoints[endpoint](body)).finally(() => {
      if (editing.get(id)?.run === run) editing.delete(id)
    })
    editing.set(id, { endpoint, run })
    return run
  }
  const imEndpoint = async (endpoint, body) => {
    // A link or a removal changes which accounts are free right away.
    if (endpoint === 'im-link' || endpoint === 'im-remove') availableAt = 0
    const result = endpoint === 'im-update' || endpoint === 'im-remove' || endpoint === 'im-retry'
      ? await edit(endpoint, body ?? {})
      : await endpoints[endpoint]?.(body ?? {})
    if (result === undefined) throw new Error(`Unknown endpoint ${endpoint}`)
    if (endpoint !== 'im-retry') void sync()
    void diffCards()
    return result
  }

  // ------------------------------------------------------------------ im via
  // IM-originated user messages, keyed by session and event seq, so the client
  // can tag a message with the platform it came from. A Session's entries go
  // when it stops being the chat's current part.
  const imVia = new Map()
  const imViaView = () => {
    for (const sessionId of imVia.keys()) if (!rt.chatOwners.has(sessionId)) imVia.delete(sessionId)
    return Object.fromEntries([...imVia.entries()].map(([sessionId, seqs]) => [sessionId, { ...seqs }]))
  }

  // ----------------------------------------------------------------- outbound
  // A background result may arrive after its launch turn. The claim belongs to
  // the exact Session, binding, sender and topic and is never saved across restarts.
  const turnWork = new Map()
  const launchOrigins = new Map()
  const sameRoute = (a, b) => sameImOrigin(a, b) && topicOf(a.reply) === topicOf(b.reply)
  const noticeIdentity = (message) => {
    const source = message?.source
    if (source?.kind === 'tool-jobs') {
      const text = message.content?.[0]?.text
      const id = typeof text === 'string' ? /^background job (\S+)(?=\s|$)/.exec(text)?.[1] : undefined
      return { kind: 'job', id, progress: source.progress === true }
    }
    if (source?.kind === 'subagent-settled') return { kind: 'child', id: source.senderSessionId, progress: false }
    return { kind: undefined, id: undefined, progress: false }
  }

  const noteWork = (id, key, late) => {
    const work = turnWork.get(id)
    const origin = origins.get(id)
    if (work === undefined || origin === undefined || mixed.has(id) || rt.groupOwners.has(id)) return
    work.launches.set(key, { origin, late })
  }

  const finishWork = id => {
    const work = turnWork.get(id)
    turnWork.delete(id)
    if (work === undefined || work.nonIm || mixed.has(id) || !originOf(id)) return
    for (const [key, entry] of work.launches) {
      // A continuable child may complete silently, then run for another caller.
      if (!entry.late || !sameRoute(entry.origin, origins.get(id))) continue
      launchOrigins.delete(key)
      launchOrigins.set(key, { id, origin: entry.origin })
      while (launchOrigins.size > LAUNCH_ORIGINS_MAX) launchOrigins.delete(launchOrigins.keys().next().value)
    }
  }

  function claimNotice(id, message) {
    const { kind, id: job, progress } = noticeIdentity(message)
    const member = rt.groupOwners.get(id)
    const work = turnWork.get(id)
    const key = kind + ':' + job
    const current = work?.launches.get(key)
    const late = launchOrigins.get(key)
    const saved = current?.origin ?? (late?.id === id ? late.origin : undefined)
    if (!progress) {
      work?.launches.delete(key)
      if (late?.id === id) launchOrigins.delete(key)
    }
    const room = rt.roomOf(id)
    const expected = room ? 'room:' + room.id : 'bot:' + rt.chatOwners.get(id)
    const target = resolveOrigin(saved)
    if (member === undefined && job !== undefined && !work?.nonIm && !mixed.has(id)
      && target !== undefined && saved.binding === expected && runners.has(saved.connId)
      && (saved.senderId === undefined || paired(target.conn, saved.senderId))
      && (current === undefined || sameRoute(saved, origins.get(id)))) {
      claimOrigin(id, saved.connId, saved.chatKey, saved.senderId, saved.binding, saved.reply)
      return
    }
    dropOrigin(id)
    if (member !== undefined) {
      const owner = rt.roomOf(member.roomId)
      if (owner !== undefined) {
        const roomId = rt.sessionOfRoom(owner)
        pendingReset.delete(roomId)
        dropOrigin(roomId)
      }
    }
  }

  ctx.on('session/event', (session, event) => {
    if (event.type === 'turn/start') {
      turnWork.set(session.id, { turn: event.data?.turn, launches: new Map(), nonIm: false })
      const room = rt.roomOf(session.id)
      if (room === undefined) {
        resetOrigin(session.id)
      } else {
        const working = rt.roomActive?.(room.id) || (rt.roomWorkView?.()[room.id] ?? []).length > 0
        // A group's own Session can start a turn for the last member's late result after
        // its relay turn ended, when no work looks active. Keep the origin until the
        // turn's first message says whether it continues the work the chat asked for.
        if (!working) pendingReset.add(session.id)
      }
    }
    const data = event.data
    if (event.type === 'job/registered' && data?.owner === session.id && typeof data.jobId === 'string') {
      noteWork(session.id, 'job:' + data.jobId, true)
    }
    if (event.type === 'job/settled' && data?.cause === 'teardown' && typeof data.jobId === 'string') {
      const key = 'job:' + data.jobId
      turnWork.get(session.id)?.launches.delete(key)
      if (launchOrigins.get(key)?.id === session.id) launchOrigins.delete(key)
    }
    if (event.type === 'subagent/catalog' && Number.isInteger(data?.version) && data.version >= 0
      && ['one-shot', 'continuable'].includes(data.mode) && typeof data.childId === 'string') {
      noteWork(session.id, 'child:' + data.childId, data.mode === 'one-shot')
    }
    if (event.type === 'user/message') {
      const source = event.data?.source
      const imOrigin = source?.imOrigin
      const rpcId = source?.rpcId
      // Model context uses user-role events without creating a new request. A notice can wake
      // a group's own Session by itself, so as that turn's first message it settles the reset.
      if (source?.kind === 'tool-jobs' || source?.kind === 'subagent-settled') {
        if (pendingReset.delete(session.id)) resetOrigin(session.id)
        claimNotice(session.id, event.data)
        return
      }
      if (imOrigin === undefined && rpcId === undefined && isModelContext(source)) {
        if (source.form === 'notice' && pendingReset.delete(session.id)) resetOrigin(session.id)
        return
      }
      // A late member result or part-switch handoff continues the work the chat asked for;
      // any other first message starts a fresh turn, which clears the previous turn's origin.
      if (pendingReset.delete(session.id) && !(typeof imOrigin === 'string' || (source?.kind === SOURCE_KIND && source.role === 'post'))) resetOrigin(session.id)
      if (typeof imOrigin === 'string') {
        const resumed = resumedOrigins.get(imOrigin)
        resumedOrigins.delete(imOrigin)
        if (resumed === undefined) dropOrigin(session.id)
        else claimOrigin(session.id, resumed.connId, resumed.chatKey, resumed.senderId, resumed.binding, resumed.reply)
      } else if (typeof rpcId === 'string' && rpcId.startsWith('im:')) {
        if (Number.isInteger(event.seq)) imVia.set(session.id, { ...imVia.get(session.id), [event.seq]: rpcId.split(':')[1] })
        // The chat this message came from is the one its turn answers. A message this
        // process never registered — after a restart, or a redelivery — leaves no origin.
        const asked = requests.get(rpcId)
        requests.delete(rpcId)
        if (asked === undefined) {
          markWithheldOrigin(session.id, 'unknown IM request', rpcId.split(':')[1])
          dropOrigin(session.id)
        } else {
          claimOrigin(session.id, asked.connId, asked.chatKey, asked.senderId, asked.binding, asked.reply)
          cancelFeishuTurn(session.id)
          if (asked.mark !== undefined) holdWorkMark(session.id, asked.mark)
          const runner = runners.get(asked.connId)
          if (asked.feishu && !mixed.has(session.id) && asked.reply && runner?.handle?.progress) {
            const { mode, voice } = asked.feishu
            feishuTurns.set(session.id, createFeishuTurn({
              mode,
              voice,
              signal: runner.controller.signal,
              isCurrent: () => resolveOrigin(asked) !== undefined && runners.get(asked.connId) === runner,
              sendProgress: (caption, options) => runner.handle.progress(asked.reply, caption, options),
              t: text,
              warn: () => rt.warn('ds-bot: Feishu progress or voice delivery could not be confirmed'),
            }))
          }
        }
      } else if (typeof rpcId === 'string' && rpcId.startsWith('api:')) {
        const work = turnWork.get(session.id)
        if (work) work.api = true
        dropOrigin(session.id)
      } else if (source?.kind === 'web' && !origins.has(session.id)) {
        const work = turnWork.get(session.id)
        if (work) work.nonIm = true
      } else if (source?.kind === 'user' && typeof rpcId === 'string' && /^\d+$/.test(rpcId)
        && rt.chatOwners.has(session.id) && origins.has(session.id)) {
        // An owner responding to a pending IM question keeps the current reply address.
        const work = turnWork.get(session.id)
        if (work) work.nonIm = true
      } else if (source?.kind === REPLY_KIND) {
        // Web and phone answers carry no registered IM request.
        dropOrigin(session.id)
      } else if (source?.kind === SOURCE_KIND && source.role === 'post') {
        // A member's late result relayed into the group's own Session. The group's work
        // is still the answer to the chat that asked, wherever the member runs.
      } else {
        // A message from the Web UI, a peer Bot or a scheduled task: this turn is not an
        // IM chat's to answer, even when an earlier turn of this Session was.
        dropOrigin(session.id)
      }
    }
    if (event.type === 'turn/end') {
      recordWithheldQuestions()
      finishWork(session.id)
      // Whether the turn completed, failed or was stopped, the Bot is no longer working on these messages.
      clearWorkMarks(session.id)
      const feishu = feishuTurns.get(session.id)
      feishuTurns.delete(session.id)
      const reason = event.data?.reason?.kind
      feishu?.finish(reason === 'completed' ? 'success' : reason === 'aborted' ? 'cancelled' : 'error')
      // A group's own Session ends its relay turn at once while its members keep
      // working and post later; only a Bot's turn ending ends the chat's claim. A
      // pending reset means the turn never got a message to classify, so apply it now.
      if (rt.roomOf(session.id) === undefined) {
        resetOrigin(session.id)
        detachHeldOrigin(session.id)
      } else if (pendingReset.delete(session.id)) {
        resetOrigin(session.id)
      }
    }
    const botId = rt.chatOwners.get(session.id)
    if (botId === undefined) {
      // A group's own chat has no Bot of its own; its lines go out from onRoomLine.
      imVia.delete(session.id)
      return
    }
    const origin = originOf(session.id)
    if (origin === undefined) return
    const feishu = feishuTurns.get(session.id)
    feishu?.observe(event)
    for (const item of rt.displayItems(session.id, [event])) {
      if (item.kind !== 'bot' && item.kind !== 'view') continue
      // "[PASS]" and the like is how a Bot stays out of a chat: nothing goes out.
      if (item.kind === 'bot' && isSilentTurnText(item.text)) continue
      const body = item.kind === 'bot' ? item.text : viewCardText({ title: item.title, view: item.view }) || (item.title ?? '')
      const after = item.kind === 'bot' ? feishu?.reply(body) : undefined
      sendTo(origin.conn, origin.chatKey, { ...origin.chat, key: origin.chatKey }, body, undefined, after)
    }
  })

  rt.onRoomLine((room, line) => {
    if (line.botId === undefined || line.kind !== undefined || typeof line.text !== 'string' || line.text.trim() === '') return
    const origin = originOf(room.sessionId ?? room.id)
    if (origin === undefined) return
    const body = `**${line.who}**: ${line.text}`
    sendTo(origin.conn, origin.chatKey, { ...origin.chat, key: origin.chatKey }, body)
  })

  rt.onApproval((kind, data) => {
    if (kind === 'open') {
      if (data.money === true) return
      void (async () => {
        const sessionId = data.roomId !== undefined ? (rt.roomOf(data.roomId)?.sessionId ?? data.roomId) : chatOfBot(data.botId)
        const origin = originOf(sessionId)
        if (origin === undefined) return
        const bot = rt.botOf(data.botId)
        const buttons = supportsButtons(origin.conn) ? cardButtons.approval(data.id) : undefined
        await sendCard(origin.conn, `a:${data.id}`, [{ chatKey: origin.chatKey, chat: origin.chat }], cardText.approval(bot?.name ?? '?', data), buttons)
      })().catch(error => rt.warn('ds-bot: im approval card failed: %s', error))
      return
    }
    void (async () => {
      for (const conn of Object.values(connections())) {
        await settleCard(conn.id, `a:${data.id}`, data.outcome === 'allowed-once' ? text('allow') : data.outcome === 'rejected' ? text('reject') : text('answered'))
        await settledEdits(conn)
      }
    })().catch(() => {})
  })

  rt.onSaved(() => {
    for (const [key, { id }] of launchOrigins) {
      if (!rt.chatOwners.has(id) && !rt.roomOf(id)) launchOrigins.delete(key)
    }
    recordWithheldQuestions()
    void trackOutbound(diffCards().then(settleGone)).catch(error => rt.warn('ds-bot: IM cards could not be updated: %s', error))
    void sync().catch(() => {})
  })

  let interval
  ctx.effect(() => {
    interval = setInterval(() => {
      void rt.refresh().then(() => sync()).catch(() => {})
    }, RECONCILE_MS)
    interval.unref?.()
    void rt.load().then(() => sync()).catch(() => {})
    let idleTimer
    const sweep = () => { void cleanIdleChatBots().catch(error => rt.warn('ds-bot: unused chat Bots not cleaned up: %s', error?.message ?? error)) }
    const firstSweep = setTimeout(() => {
      sweep()
      idleTimer = setInterval(sweep, IDLE_BOTS_EVERY_MS)
      idleTimer.unref?.()
    }, IDLE_BOTS_FIRST_MS)
    firstSweep.unref?.()
    return () => {
      stopped = true
      clearTimeout(firstSweep)
      clearInterval(idleTimer)
      clearInterval(interval)
      resumedOrigins.clear()
      launchOrigins.clear()
      withheldOrigins.clear()
      withheldQuestions.clear()
      sentQuestions.clear()
      turnWork.clear()
      return Promise.all([...runners.keys()].map(stop)).then(async () => {
        for (const held of runtimes.values()) if (held.timer !== undefined) clearTimeout(held.timer)
        await Promise.all([...runtimes.keys()].map(writeRuntime)).catch(() => {})
      })
    }
  }, 'ds-bot: im')

  const imView = () => ({
    connections: Object.values(connections()).map(viewOf),
    platforms: IM_PLATFORMS.filter(platform => adaptersFor().includes(platform.id)).map(platform => platform.id),
    pendingRemovals: Object.entries(state.im?.pendingRemovals ?? {}).map(([id, record]) => ({ id, platform: record.platform })),
  })
  const imStatusView = () => Object.fromEntries([...new Set([...statuses.keys(), ...sendStatuses.keys()])].map((id) => {
    const status = combinedStatus(id)
    return [id, { state: status.state, ...(status.error !== undefined ? { error: status.error } : {}), at: status.at }]
  }))

  // The chats a Bot can read: those whose messages it answers (bound to it, or a
  // private chat that falls back to the connection's Bot) and, for the Bot a connection
  // belongs to, every chat registered on that connection, its groups and the owner's
  // private chat included. Muse (owner's 12-07 choice): with `everywhere` a Bot lists every chat
  // registered on a connection, which is how `im_send` reaches the chats of other Bots; `own`
  // still marks the chats it answers. Only connected ones can be written to. A chat goes by its
  // title; the key stands in where there is no title and is added where two share one.
  const ownsChat = (conn, chat, botId) => botId === conn.botId || resolveTarget(conn, chat)?.botId === botId
  const chatsOfBot = (botId, { everywhere = false } = {}) => {
    const out = []
    for (const conn of Object.values(connections())) {
      for (const [chatKey, chat] of Object.entries(conn.chats ?? {})) {
        if (!everywhere && !ownsChat(conn, chat, botId)) continue
        // A Bot's own chats: those it answers and, for the connection's Bot, the owner's private chat.
        const own = resolveTarget(conn, chat)?.botId === botId
          || (botId === conn.botId && chat.kind === 'direct' && chat.personId !== undefined && chat.personId === conn.paired?.[0]?.id)
        out.push({ conn, chatKey, chat, own })
      }
    }
    const shared = title => out.filter(item => item.chat.title === title).length > 1
    for (const item of out) {
      const title = item.chat.title
      item.name = !title ? item.chatKey : shared(title) ? `${title} (${item.chatKey})` : title
    }
    return out
  }
  // One of a Bot's chats by its listed name, title or key. With none named, its one own
  // chat (so the main Bot reaches the owner), or its only chat; the rest of a connection's
  // chats are reached by name. A title two chats share picks neither: the listed names
  // tell them apart.
  // `fallback` is what an unnamed pick may choose from when the Bot has no chat of its own.
  const pickChat = (chats, chatName, fallback = chats) => {
    const unnamed = chatName === undefined || chatName === ''
    const own = chats.filter(item => item.own)
    const matches = !unnamed ? chats.filter(item => item.name === chatName || item.chatKey === chatName || item.chat.title === chatName)
      : own.length > 0 ? own : fallback
    if (matches.length === 1) return { picked: matches[0] }
    return { error: unnamed || matches.length > 1 ? 'which' : 'unknown' }
  }
  const imChatsOf = botId => chatsOfBot(botId).map(item => ({ name: item.name, platform: item.conn.platform, kind: item.chat.kind, connected: runners.has(item.conn.id) }))
  /**
   * Send a Bot's own message to one of its chats. When files are supplied, queue
   * them after the text and report the delivery state of each item.
   * @param {string} botId - The Bot that writes.
   * @param {string | undefined} chatName - The chat's name as listed, its title or its key; may be left out when the Bot has one chat.
   * @param {string} body - Message text.
   * @param {{ root: string, workspace: string, base: string, paths: string[] }} [files] - Canonical and configured workspace, the session folder and paths to send.
   * @returns {Promise<object>} A chat receipt, delivery observations for a file send, or a routing error.
   */
  // A linked connection writes first into a chat only through a channel that sends
  // unprompted and a chat that told us where it lives; Feishu needs its rich bridge.
  const canWriteFirst = (conn, chat) => {
    const handle = runners.get(conn.id)?.handle
    return richFeishu(conn) ? handle?.rich === true : handle?.canPush === true && chat.route !== undefined
  }
  const imSend = async (botId, chatName, body, files) => {
    const chats = chatsOfBot(botId, { everywhere: true })
    const names = chats.map(item => item.name)
    if (chats.length === 0) return { error: 'none', chats: names, connections: Object.keys(connections()).length }
    // Without a name a Bot writes to its own chat; it does not pick one of the other chats on its own.
    const { picked, error } = pickChat(chats, chatName, chats.filter(item => item.conn.botId === botId))
    if (picked === undefined) return { error, chats: names }
    const runner = runners.get(picked.conn.id)
    if (runner === undefined) return { error: 'offline', chats: names }
    if (linkOf(picked.conn) !== undefined && !canWriteFirst(picked.conn, picked.chat)) return { error: 'reply-only', chats: names }
    const chat = { key: picked.chatKey, kind: picked.chat.kind, title: picked.chat.title }
    if (files === undefined) {
      await sendTo(picked.conn, picked.chatKey, chat, body)
      return { sent: picked.name }
    }
    const handle = runner.handle
    if (handle === undefined) return { error: 'offline', chats: names }
    if (typeof handle.sendFile !== 'function') return { error: 'noFiles', platform: platformLabel(picked.conn), chats: names }
    const accountId = picked.conn.account?.id
    const legacy = linkOf(picked.conn)
    const fingerprint = picked.conn.dshIm?.fingerprint
    const allowed = () => {
      const conn = connections()[picked.conn.id]
      const current = conn?.chats?.[picked.chatKey]
      return accountId !== undefined && current !== undefined && conn.enabled !== false && conn.platform === picked.conn.platform
        && conn.account?.id === accountId && linkOf(conn) === legacy && conn.dshIm?.fingerprint === fingerprint
        && (legacy === undefined || canWriteFirst(conn, current))
    }
    const accepted = []
    const refused = []
    for (const path of files.paths) {
      try {
        accepted.push(await checkWorkFile({ ...files, path, limit: handle.fileLimit, inData: rt.inData }))
      } catch (error) {
        if (error?.refused !== true) throw error
        refused.push({ name: path, state: 'dropped', reason: error.message })
      }
    }
    if (runners.get(picked.conn.id) !== runner || !allowed()) return { error: 'offline', chats: names }
    const items = []
    if (body !== '') items.push({ name: 'message', job: { chat, text: body, allowed } })
    for (const file of accepted) {
      items.push({ name: file.name, job: { chat, file: { ...file, id: randomUUID(), root: files.root }, allowed } })
    }
    let timer
    const deadline = new Promise((resolve) => { timer = setTimeout(resolve, FILE_WAIT_MS, { state: 'pending' }) })
    try {
      const deliveries = await Promise.all(items.map(async ({ name, job }) => ({
        name,
        ...await Promise.race([observeSend(picked.conn, picked.chatKey, job), deadline]),
      })))
      return { sent: picked.name, deliveries: [...deliveries, ...refused] }
    } finally {
      clearTimeout(timer)
    }
  }

  const imAvailableView = () => available.map(entry => ({ ...entry }))

  /**
   * Read one of a Bot's chats as its dsh-im connection saw it.
   * @param {string} botId - The Bot that reads.
   * @param {string | undefined} chatName - The chat's name as listed, its title or its key; may be left out when the Bot has one chat.
   * @param {number} limit - How many messages, 1 to 50.
   * @returns {Promise<{ chat: string, coverage?: string, messages: object[] } | { error: 'none' | 'which' | 'unknown' | 'offline' | 'unsupported', chats: string[] }>}
   */
  const imHistory = async (botId, chatName, limit) => {
    const chats = chatsOfBot(botId)
    const names = chats.map(item => item.name)
    if (chats.length === 0) return { error: 'none', chats: names }
    const { picked, error } = pickChat(chats, chatName)
    if (picked === undefined) return { error, chats: names }
    if (!runners.has(picked.conn.id)) return { error: 'offline', chats: names }
    const handle = runners.get(picked.conn.id)?.handle
    if (typeof handle?.history !== 'function') return { error: 'unsupported', chats: names }
    const read = await handle.history(picked.chatKey, limit)
    return {
      chat: picked.name,
      ...(read.coverage === undefined ? {} : { coverage: read.coverage }),
      messages: read.events.map(entry => ({
        at: entry.at,
        from: entry.direction === 'outbound' ? 'sent here' : (entry.actor?.name ?? entry.actor?.id ?? 'someone'),
        text: String(entry.text ?? ''),
        ...(Array.isArray(entry.attachments) && entry.attachments.length > 0 ? { attachments: entry.attachments.map(item => item.name ?? item.kind) } : {}),
      })),
    }
  }

  Object.assign(rt, { imView, imStatusView, imAvailableView, imViaView, imEndpoint, imWhenIdle, questionImWithheld, holdImOrigin, peekImOrigin, dropImOrigin, imChatsOf, imSend, imHistory, imIdleBotReport: idleBotReport, imIdleBotLog: idleBotLog, imCleanIdleBots: cleanIdleChatBots, imSetIdleDays: setIdleDays })
}
