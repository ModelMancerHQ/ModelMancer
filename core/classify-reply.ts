// What a message is: new work, a go-ahead, a question about progress, praise or a complaint.

import { any, ASKING_VERBS, CLAUSE, maybe, opening, ORDERING_VERBS, says, STARTING_VERBS, whole } from './classify-words'
import { IRREVERSIBLE, ownWords, riskyWords, signalsIn } from './classify-signals'
import { inEnglish } from './german'

export type MessageKind = 'new-task' | 'follow-up' | 'approval' | 'progress' | 'negative' | 'positive'

/** A resumed or compacted session opens with a summary of the earlier conversation: not a new task. */
const RESUMED = /^\s*(This session is being continued from a previous conversation|Summary:|<summary>)/i

/** Claude Code's own notice that background work finished: part of the task that started it, nobody's request. */
const AUTOMATIC = /^\s*(\[SYSTEM NOTIFICATION|<task-notification>)/

const APPROVAL = new RegExp(String.raw`^\s*${any(
  'y(?:es|ep|eah|up)?', 'ok(?:ay)?', 'sure', 'go(?: ahead| on)?', 'proceed', 'do it', 'ship it', 'approved?', 'lgtm', 'sounds good', 'looks good', String.raw`start(?: it| step \d+)?`,
  'ja', 'passt', String.raw`mach(?: weiter)?(?=[\s.!]*$)`,
)}\b`, 'i')

const GOES_ON = /^[\s,.!:;-]*(?:(?:now|then|and|so|please|pls|let'?s|you can|we can)[\s,]+)*(?:go|do|proceed|continue|start|ship|next|keep|build|run|deploy|release|commit|push|merge|send|finish|move on|apply|use)\b/i

/** Between numbers: "1 to 4", "2 and 3". */
const AND = any('-', 'to', 'through', 'and', ',', '&', String.raw`\+`)
const COUNT = any(String.raw`\d{1,2}`, 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten')
/** The go-ahead for work just laid out: "do all four", "yes, 1 to 4", "implement the first two". */
const DO_IT = new RegExp(
  String.raw`^\s*(?:${any('yes', 'yep', 'yeah', 'ok(?:ay)?', 'sure', 'great', 'perfect', 'good', 'please', 'pls', 'then', 'now', 'and', "let'?s", 'go ahead and', 'just')}[\s,.!:]+){0,3}` +
    String.raw`${any('do', 'implement', 'build', 'fix', 'add', 'make', 'apply', 'start', 'go (?:for|with)', 'take', 'execute', 'run with', 'tackle')}\s+` +
    any(
      '(?:it|this|that|them|these|those|everything|both)(?: all)?',
      'all(?: of (?:it|them|these|those|the above))?',
      String.raw`(?:the |all )?(?:first |last |other )?(?:the )?${COUNT}(?:\s*${AND}\s*\d{1,2})*`,
      '(?:your|the) (?:plan|list|suggestions?|proposals?|recommendations?|whole (?:thing|list|lot))',
    ) +
    String.raw`(?:\s+${any('please', 'now', 'then', 'too', 'as well', 'fixes', 'points', 'items', 'steps', 'tasks', 'things', 'of them', 'one by one', 'in order')})*\s*[.!]*\s*$`,
  'i',
)

/** "1, 3 and 4" */
const YES_NUMBERS = new RegExp(String.raw`^\s*(?:(?:yes|yep|ok(?:ay)?|sure|please)[\s,.!:]+)?(?:#?\d{1,2}\s*${AND}\s*)+#?\d{1,2}\s*(?:please)?[.!]*\s*$`, 'i')

const MANY_OF_THEM = says('all', 'everything', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'list', 'plan', 'suggestions', 'proposals', 'recommendations', 'whole')

/** Whether a short reply gives the go-ahead for work just laid out, and whether that is much of it (three things or more); null: no such reply. */
export function goAhead(raw: string): { many: boolean } | null {
  const t = inEnglish(ownWords(raw))
  if (t.length > 120 || !(DO_IT.test(t) || YES_NUMBERS.test(t))) return null
  const n = (t.match(/\d{1,2}/g) ?? []).map(Number)
  const range = /\d\s*(-|to|through)\s*\d/i.test(t) && n.length >= 2 ? n.at(-1)! - n[0]! + 1 : n.length
  return { many: MANY_OF_THEM.test(t) || range >= 3 || (n.length === 1 && n[0]! >= 3 && /\b(first|last|all)\b/i.test(t)) }
}

const CONTINUE = /^\s*(continue|next|retry|again|keep going|weiter|and\??|then\??|wait|stop|hold on)\b/i

/** "How long does it take" asks about the task here; "how long does a migration take" is a question of its own. */
const HOW_LONG = String.raw`how long(?! (?:would|should|did)\b| (?:does|do|has|is) (?!(?:it|this|that)\b))`
const PROGRESS = says('status', 'progress', HOW_LONG, 'eta', 'is it (?:done|running|finished|working)', "what'?s (?:the )?status", 'where (?:are we|does it stand)', 'still running', 'any update')

const NEGATIVE = /^\s*(no\b|nope|wrong|that'?s (wrong|not (it|right))|doesn'?t work|didn'?t work|still (broken|failing|wrong)|revert|undo|that broke|you broke|falsch|geht nicht)/i

const POSITIVE = /^\s*(?:(?:ok(?:ay)?|yes|yep|ah|oh|cool)[\s,.!]+)?(perfect|great|thanks?|thank you|thx|cheers|works( now)?|nice|awesome|excellent|well done|super|danke|passt)\b/i

/** "continue", "keep going": the task goes on as it was. */
export const resumes = (own: string): boolean => /^\s*(continue|next|retry|again|keep going|go on|weiter)\b/i.test(own)

/** What a message is, read from the person's own words. */
export function kindOf(raw: string): MessageKind {
  if (RESUMED.test(raw) || AUTOMATIC.test(raw)) return 'follow-up'
  const own = ownWords(raw)
  if (!own) return raw.trim() ? 'new-task' : 'follow-up' // a bare paste is new material
  const t = inEnglish(own)
  const strong = signalsIn(t).some((s) => s.weight >= 3)
  if (own.length <= 120 && NEGATIVE.test(t)) return 'negative'
  if (own.length <= 80 && PROGRESS.test(t) && !strong && !ORDERS_WORK.test(t)) return 'progress'
  // Risky or hard-to-undo work ("fix the payment bug", "drop the users table") always starts a task,
  // however short, so it gets its own risk reading and is not taken as praise or approval. Praise that
  // only names risky work ("thanks, the async fix works") asks for nothing and stays praise.
  if (IRREVERSIBLE.test(t) || (riskyWords(t) && ASKS_FOR_WORK.test(t))) return 'new-task'
  // Praise that goes on to say what comes next ("great, go ahead") is the go-ahead, not a thank-you.
  if (goAhead(own)) return 'approval'
  if (own.length <= 120 && POSITIVE.test(t)) {
    const after = afterPraise(t)
    // Praise may be only the opening: what follows is a complaint, or work of its own.
    const turn = after.split(/\b(?:but|however|except|although|though|only)\b/i).slice(1).join(' ').trim()
    if (turn ? COMPLAINT.test(turn) && !SETTLED.test(turn) : COMPLAINS_AT_ONCE.test(after) && !SETTLED.test(after)) return 'negative'
    if (WANTS.test(after)) return 'new-task'
    if (own.length <= 60 && !strong) {
      if (ORDERS_WORK.test(after)) return STARTS_WORK.test(after) && after.split(/\s+/).length >= 4 ? 'new-task' : GOES_ON.test(after) ? 'approval' : 'follow-up'
      if (GOES_ON.test(after)) return 'approval'
      // "ok great, now the backend": the yes comes first, and then what is next.
      if (/^\s*(?:ok(?:ay)?|yes|yep)\b/i.test(t) && !justThanks(own) && !turn && !COMPLAINT.test(after)) return 'approval'
      return /\?|\b(?:but|however|except|although|though)\b/i.test(after) ? 'follow-up' : 'positive'
    }
  }
  // "ok, now write the migration" starts new work: approve only when what follows adds no task signal.
  if (own.length <= 60 && APPROVAL.test(t) && !signalsIn(t.replace(APPROVAL, '')).some((s) => s.weight >= 2)) return 'approval'
  if (own.length <= 60 && CONTINUE.test(t)) return 'follow-up'
  // A few words that name their own work ("rewrite the backend in Go"), not a change to what is there ("make it blue").
  if (own.length <= 25 && !strong && !(STARTS_WORK.test(t) && t.split(/\s+/).length >= 4)) return 'follow-up'
  return 'new-task'
}

/** What is left of a message after its opening praise. */
const afterPraise = (t: string): string => t.replace(POSITIVE, '').replace(/^[\s,.!:;-]*(?:(?:now|then|and|so|please|pls|also|next)[\s,]+)*/i, '').trim()

const COMPLAINT = says(
  'wrong', 'slow', 'empty', 'broken', 'breaks', 'missing', 'nothing', 'fail(?:s|ed|ing)?', 'crash(?:es|ed|ing)?', 'ugly', 'off by', 'still',
  "doesn'?t", 'does not', "didn'?t", "isn'?t", 'is not', "aren'?t", 'not (?:working|right|there|what|on|in|for|with|when)',
)

/** A fault named at once, with nothing that could make it praise ("still works", "nothing to add"). */
const COMPLAINS_AT_ONCE = new RegExp(`^(?:it |it'?s |this |that |is |are |all )*(?:still )?${any(
  'wrong', 'slow', 'empty', 'broken', 'missing', 'ugly', String.raw`fails\b`, 'failing', 'crashes', 'crashing',
  "still (?:not|doesn'?t|does not|isn'?t|the same)",
  'nothing (?:loads|works|happens|shows|appears|changed|renders)',
  "(?:doesn'?t|does not|won'?t) (?:work|load|start|show|run|build|compile|open|save|fit)",
  'not (?:working|right|there|on|in|for|with|when)',
  String.raw`(?:not|nicht)[\s.!]*$`,
)}\\b`, 'i')

/** Something else is wanted, said as a wish or a question. */
const WANTS = new RegExp([
  String.raw`\b(?:i|we)(?: also| still| now| really)* (?:need|want)\b(?! to (?:thank|say))`,
  String.raw`\b(?:i|we)(?:'d| would)(?: also| really)* like (?:an?|the|to (?:have|add|see|get|change|use)|more|some|another)\b`,
  String.raw`\b(?:can|could|would|will) (?:we|you|it|i) (?!be\b)`,
  String.raw`\b(?:how|what) about\b`,
].join('|'), 'i')

/** Nothing but thanks, from beginning to end. */
const FINE = any('good', 'great', 'perfect', 'fine', 'right')
const NOW_WELL = '(?: now| well| great| fine| perfectly)?'
const SYMBOLS = String.raw`[\s,.!:;)]|👍|🙏|🎉|🚀|🙌|👏|💯|✅|🔥|😀|😃|😄|😊|😍|🥳|❤|[\u{1F3FB}-\u{1F3FF}]|️`
const THANKS_ONLY = new RegExp(`^${any(
  '(?:so|very) much', 'a lot', 'again', 'for (?:now|today|that|the help|your help)',
  "(?:that|it|this|everything)(?:'?s| is| was)?(?: all| it| good| great| perfect| fine)",
  `(?:that|it|this|everything) (?:works|helps|helped|did it|fixed it|looks ${FINE})${NOW_WELL}`,
  `works${NOW_WELL}`, `looks ${FINE}`,
  '(?:good|great|nice|excellent) (?:job|work)', '(?:job|work)', 'well done', 'all good',
  'thank you', 'thanks', 'perfect', 'great', 'nice', 'awesome', 'super', 'claude', 'you', 'and',
  'sieht gut aus', "das war'?s", 'danke', 'sch(?:ö|oe)n', 'sehr', 'vielen dank', 'dir',
  SYMBOLS,
)}*$`, 'iu')

/** The trouble named is over ("thanks, the crash is gone"). */
const SETTLED = says('gone', 'fixed', 'no longer', 'no more', 'any ?more', 'resolved', 'solved', String.raw`no (?:errors?|crash(?:es)?|fail\w*)`, 'not (?:wrong|broken|slow)')

/** Praise and nothing to act on: no thought is needed. */
export const justThanks = (own: string): boolean => {
  // "super, aber …" says more in the person's words than its translation may keep.
  const t = inEnglish(own)
  return own.length <= 60 && THANKS_ONLY.test(t.replace(POSITIVE, '').trim())
}

// A request for work: an action word that starts the message or a clause ("thanks, now add refunds").
const ASKS_FOR_WORK = new RegExp(String.raw`(?:${CLAUSE}|\b(?:now|then|also|and|next|please|pls|can you|could you)\s+)${any(...ASKING_VERBS)}\b`, 'i')

/** Work asked for in the form of a question, or after one ("can you build …", "is it done? then add …"). */
const ORDERS_WORK = new RegExp(String.raw`(?:${CLAUSE}|\b(?:now|then|also|and|next|please|pls|just|(?:can|could|would|will) (?:you|we|i))\s+)(?:please |just |also |now )*${any(...ORDERING_VERBS)}\b`, 'i')

/** Work that names what it is about ("add a search box"), not a change to what is there ("make it blue"). */
const STARTS_WORK = new RegExp(String.raw`^\s*${opening('please', 'pls', 'now', 'ok', 'can you', 'could you')}${any(...STARTING_VERBS)}\s+(?!(?:it|this|that|them|these|those|one|another|more)\b)`, 'i')

const TROUBLE = any('errors?', 'bugs?', 'crash(?:es)?', 'problems?', 'issues?', 'warnings?', 'failures?', 'flicker(?:ing)?', 'leaks?')
const THANKED = any('now', 'again', 'any ?more', 'at all', 'for today', 'well', 'great', 'fine', 'perfectly')
/** One clause that says the work came out well, from beginning to end: "it still works", "the crash is gone". */
const CONTENT = whole(
  any(
    `${maybe('it ', 'that ', 'this ', 'everything ', 'all ')}${maybe('still ', 'now ')}${any('works', 'runs', `looks ${FINE}`)}`,
    "(?:(?:it|that|this|everything)(?: is|'?s) )?(?:still )?(?:fine|perfect|fixed|solved|all green)",
    // "danke, fast" is German for "almost".
    "(?:(?:it|that|this|everything)(?: is|'?s) (?:still )?|still )fast",
    String.raw`the (?:\w+ ){0,2}${TROUBLE} (?:is|are) (?:gone|fixed|solved|resolved)`,
    String.raw`the (?:missing|broken|failing|slow|wrong) \w+(?: \w+)? (?:works|passes|is (?:fast|right|fixed))`,
    String.raw`the missing \w+(?: \w+)? is back`,
    String.raw`no (?:more )?(?:wrong \w+|${TROUBLE})`,
    'nothing (?:else|more|to add|missing|broke|broken|failed)',
    "(?:(?:it|that) (?:is not|isn'?t) |not )(?:broken|slow|wrong) (?:any ?more|now)", 'not bad',
    "(?:it )?(?:doesn'?t|does not) (?:crash|hang|fail|freeze|flicker|leak) (?:any ?more|now)",
    '(?:all (?:the )?)?tests pass(?:ed)?', '(?:0|none|nothing) failed',
    '(?:i (?:really )?)?(?:like|love) (?:it|that|this)',
    "(?:(?:that|this)(?: is|'?s) )?(?:all|exactly what|just what) (?:i|we) (?:wanted|needed)", 'we needed that',
    'i(?: would|\'d) like to thank you', 'what a relief', 'a (?:ton|lot|million)',
  ),
  `(?: ${THANKED})*`,
)

/** "oh great", "great, again": the words of praise, and none meant. */
const SOUR = /^\W*oh\b|^\W*(?:great|super|nice|perfect)\W+again\W*$/i

const FEHLER = any('fehler', 'abst(?:ü|ue)rze?', 'probleme?', 'warnung(?:en)?', 'bugs?')
/** The same in German, where the translation keeps too little of it. */
const ZUFRIEDEN = whole(any(
  'perfekt', 'super', 'danke', 'vielen dank', 'danke dir vielmals', 'gef(?:ä|ae)llt mir', 'passt(?: alles)?', 'alles gut',
  '(?:(?:es|das|alles) )?(?:l(?:ä|ae)uft|funktioniert|geht)(?: (?:jetzt|wieder|jetzt wieder|super|gut))?',
  `keine? ${FEHLER} mehr`, `(?:der|die|das) (?:\\w+ )?${FEHLER} (?:ist|sind) (?:weg|behoben|gel(?:ö|oe)st)`,
  'nichts (?:mehr|weiter)', 'nichts mehr kaputt', 'nicht mehr (?:langsam|kaputt|falsch)', 'nicht schlecht', '(?:immer )?noch schnell', 'ich brauche nichts mehr',
))

/**
 * Praise that says the work came out well: what learning counts as a success. "thanks, the page is blank"
 * opens the same way and says the opposite, so every clause must be one of the known forms; a message that
 * is not sure counts for nothing.
 */
export function satisfied(own: string): boolean {
  if (own.length > 120 || SOUR.test(own)) return false
  if (justThanks(own)) return true
  const all = (text: string, known: (c: string) => boolean) => {
    const clauses = afterPraise(text).split(/[,.!;:]+|\s+(?:and|but|und|aber)\s+/i).map((c) => c.trim()).filter(Boolean)
    return clauses.length > 0 && clauses.every(known)
  }
  return all(inEnglish(own), (c) => THANKS_ONLY.test(c) || CONTENT.test(c)) || all(own, (c) => THANKS_ONLY.test(c) || ZUFRIEDEN.test(c))
}

/** What an order is about. "push the branch" is one, "push rejected" and "start page is blank" are reports. */
const OBJECT = String.raw`(?:\s*$|[\s,:]+${any('it', 'this', 'that', 'them', 'these', 'those', 'the', 'a', 'an', 'all', 'both', 'everything', 'your', 'my', 'our', 'me', 'with', 'for', 'on', 'to', 'in', 'ahead', 'and', 'then', 'please', 'now', 'so', 'das', 'die', 'den', 'alles', 'es', 'weiter', String.raw`#?\d+`)}\b)`
const VERB = any(...ASKING_VERBS, 'go', 'do', 'proceed', 'continue', 'start', 'ship', 'keep', 'commit', 'push', 'merge', 'send', 'finish', 'move on', 'apply', 'use', 'take', 'mach', 'machen wir')
/** What may follow a yes: what to do, or which of the things offered. */
const THEN_DO = new RegExp(String.raw`^${opening('now', 'then', 'and', 'so', 'please', 'pls', "let'?s", 'you can', 'we can', 'just', 'dann')}(?:$|${VERB}${OBJECT}|next\s*(?:$|[:,])|(?:the )?(?:first|second|third|last|other|recommended)(?: (?:one|option|two|three))?\s*(?:please\s*)?$|(?:option|plan|version|number) \w+\s*$)`, 'i')
/** "do it again", "change it back", "not that": taken up, and not content with it. */
const NOT_CONTENT = /(?<!\p{L})(?:again|right|properly|back|not|don'?t|never|instead|mess|undo|revert|r(?:ü|ue)ckg(?:ä|ae)ngig|nicht|nochmal|noch ?mal|zur(?:ü|ue)ck|fix (?:it|this|that)|(?:is|are|was|were|has|ist|sind|fails?|failed|broke|breaks|hangs|crashes))(?!\p{L})/iu

/** A go-ahead that takes what was offered: learning counts it as a success. "ok thanks, search is down" opens like one and is none. */
export function accepts(own: string): boolean {
  const t = inEnglish(own)
  if (NOT_CONTENT.test(own) || NOT_CONTENT.test(t)) return false
  if (goAhead(own)) return true
  let rest = t
  for (let before = ''; rest !== before; ) {
    before = rest
    if (THEN_DO.test(`${rest} `)) return true
    rest = rest.replace(APPROVAL, '').replace(POSITIVE, '').replace(/^[\s,.!:;-]+/, '')
  }
  return !rest
}
