// German requests, read by the same rules as English ones.
//
// The rules in classify.ts and scope.ts are written for English. Instead of a German copy of each,
// the German words people use for work are turned into their English ones first, and the rules read
// the result. It is no translation: only words that say what is asked for, only for reading the
// request, in memory; what the person wrote is never changed. Words between a verb and its particle
// ("lege die Migration an") are kept: they may name the risk. Every word here is German only, so
// English requests come back as they were. ä, ö, ü and ß may be written ae, oe, ue and ss.

/** Other words inside a pattern, such as those between a verb and its particle. */
const GAP = /\(\?:(?: \\p\{L\}\+|\\p\{L\}\+ | \[[^\]]+\]\+)\)(?:\{\d+,\d+\}|\?)/g

/** `ä` in a pattern also stands for `ae`, and so on; `~` is any word ending. */
const word = (list: string) =>
  new RegExp(String.raw`(?<![\p{L}\p{N}_])(?:${list.replace(GAP, '($&)').replace(/ä/g, '(?:ä|ae)').replace(/ö/g, '(?:ö|oe)').replace(/ü/g, '(?:ü|ue)').replace(/ß/g, '(?:ß|ss)').replace(/~/g, String.raw`\p{L}*`)})(?![\p{L}\p{N}_])`, 'giu')

/** In order: phrases before the words in them. */
const WORDS: [RegExp, string][] = (
  [
    // A routine step, from beginning to end (with more behind it, the verb is read further down).
    ['^\\s*(?:bitte |jetzt |dann )*(?:lass~|führ~)(?: bitte| mal| jetzt| nochmals?| alle| die| meine)* (?:unit-?|integrations-?)? ?tests?(?: bitte| mal| jetzt| nochmals?| alle)* (?:laufen|aus)(?=\\s*[.!]*\\s*$|,? und (?:sag~|zeig~) mir (?:das|die) (?:ergebnis~|fehler)\\s*[.!]*\\s*$)', 'run the tests'],
    ['^\\s*(?:bitte |jetzt |dann )*lass~(?: bitte| mal| jetzt| nochmal)* den linter(?: bitte| mal| nochmal)* laufen(?=\\s*[.!]*\\s*$)', 'run the linter'],
    ['(?<=^run the tests,? )und (?:sag~|zeig~) mir (?:das|die) (?:ergebnis~|fehler)(?=\\s*[.!]*\\s*$)', 'and show me the results'],
    // What a message is
    ['(?:geht|funktioniert|klappt|läuft|tut) (?:immer noch|noch immer|leider|wieder|jetzt|noch)* ?(?:nicht|nix)', "doesn't work"],
    ['immer noch (?:kaputt|falsch|rot|der (?:gleiche|selbe) fehler)|noch immer (?:kaputt|falsch)', 'still broken'],
    ['(?:ist|sind|war) (?:leider |jetzt |total |komplett |wieder )?(?:kaputt|falsch)', 'is broken'],
    ['nein|nee|nö|^\\s*ne(?=,)', 'no'],
    ['stimmt (?:so )?nicht|das ist falsch|so nicht', "that's wrong"],
    ['rückgängig(?: machen)?|mach das wieder weg|zurücksetzen|setz~ zurück', 'undo'],
    ['wie weit (?:bist du|sind wir|ist das)|wie lange (?:noch|dauerts|dauert (?:das|es|dies)(?: noch)?)|(?:bist du|ist das|ist es) (?:schon )?fertig|läuft (?:das|es) noch|stand der dinge|wie ist der stand', 'progress'],
    ['danke(?:schön)?|vielen dank|dankeschön', 'thanks'],
    ['sehr gut|gut gemacht|wunderbar|prima|perfekt|läuft jetzt|funktioniert jetzt|geht jetzt', 'great'],
    ['^\\s*(?:jawohl|jep|genau|einverstanden|in ordnung|klingt gut|sieht gut aus|leg los|mach das(?=[\\s.!]*$)|nur zu|gerne?|passt so)', 'ok'],
    ['nochmals?|noch ?mal|erneut', 'again'],
    ['warte', 'wait'],
    // Care and size
    ['(?:denk~ )?(?:gründlich|gut|genau|scharf) nach(?:denken)?|(?:sehr |besonders |ganz )?(?:gründlich|sorgfältig)|sei (?:sehr |besonders )?vorsichtig', 'think carefully'],
    ['nicht (?:mehr )?rückgängig zu machen|unwiderruflich', 'irreversible'],
    ['lösch~ (?:bitte |mir )?alle[nrs]? (?:alten |daten|nutzer|benutzer|kunden|datensätze|backups)~', 'delete all the data'],
    ['(?:auf|in|nach) (?:die )?produktion|im? (?:live|echt)(?:betrieb|system)|produktiv(?:system|umgebung|betrieb)?', 'production'],
    ['(?:im |das |die |der )?(?:gesamte|ganze|komplette|vollständige)[nrsm]? (?:projekt|code|codebasis|system|app|anwendung|repo)', 'the whole codebase'],
    ['überall im (?:code|projekt)|in allen (?:dateien|modulen|diensten|services)|alle dateien', 'across all files'],
    ['von grund auf|komplett neu', 'rewrite the'],
    ['kleine[nrs]? (?:änderung|korrektur|fix|anpassung)', 'small change'],
    // Review, risk, design
    ['(?:mach~ )?(?:bitte )?(?:ein(?:en)? )?code-?review|(?:schau|guck|sieh)~ (?:dir |mal |bitte |kurz |nochmal )*(?:den|die|das|meine?n?|unsere?n?) (?:\\p{L}+ )?(?:code|änderungen|diff|branch|commit|pr|pull request)~(?: (?:mal|bitte|kurz))* (?:an|durch|drüber)', 'review this code'],
    ['(?:ein(?:en)?|kurze[ns]?) review|review (?:von|für) (?:meine[mnr]?|de[mnr]|unsere[mnr]?|diese[mnr]?)(?: \\p{L}+)?|reviewen?|reviewt', 'review this change'],
    ['(?:über)?prüf~|kontrollier~', 'check'],
    ['sicherheitslück~|schwachstell~|sicherheits(?!halber)~|datenschutz(?:konform|verletzung)~', 'security'],
    ['angreif~|ausnutz~|einschleus~', 'exploit'],
    ['passw(?:ört|oert|ort)~|zugangsdaten|anmeldedaten', 'password'],
    ['verschlüssel~', 'encrypt'],
    ['anmeld(?:ung|e-?seite|evorgang)|authentifizier~', 'authentication'],
    ['berechtigung~|zugriffsrecht~', 'permission model'],
    ['datenverlust~', 'data loss'],
    ['migrier~|daten(?:bank)?umzug~', 'migrate'],
    ['umstieg|umstell~ (?:auf|von)|stell~( [^,.;:!?]{1,60}) um(?=\\s*(?:$|[.,;:!?)]|und(?![\\p{L}])))', 'migrate'],
    ['zahlung~|bezahlvorgang|abrechnung~|rückerstattung~|erstattung~', 'payment'],
    ['architektur~|systementwurf', 'architecture'],
    ['entwirf|entwerf~|(?:konzipier|konzept)~', 'design the system'],
    ['(?:was|welche[rsn]?)(?: \\p{L}+)? (?:ist|wäre|sind) (?:hier |da |für uns |denn )*(?:besser|sinnvoller|am besten)|soll(?:en|te|ten)? (?:ich|wir)(?: \\p{L}+){0,6} oder|lohnt (?:es )?sich|vor-? und nachteile|pro und contra|entscheid~|abwäg~', 'which option is better, trade-offs'],
    ['vergleich~', 'compare'],
    ['strategie', 'strategy'],
    ['beweis~', 'prove'],
    ['wahrscheinlichkeit~|signifikan~|statistisch~', 'statistical'],
    // Fixing
    ['(?:die )?(?:eigentliche |genaue )?ursache~|woran (?:liegt|hängt|scheitert)|woher kommt', 'root cause'],
    ['manchmal|sporadisch~|gelegentlich~|ab und zu|unregelmäßig~|zufällig', 'intermittent'],
    ['keine ahnung,? (?:warum|wieso|woran)|alles (?:schon )?(?:probiert|versucht)', 'no idea why'],
    ['ausfall|ausgefallen|störung', 'outage'],
    ['fehlermeldung~|fehler(?:haft)?~', 'error'],
    ['(?:stürz~|schmier~)(?: \\p{L}+){0,5} ab|abst(?:ü|ue|u)rz~|abgestürzt', 'crash'],
    ['kaputt(?:e|en|er|es)?|fehlgeschlagen|schlägt(?: \\p{L}+){0,4} fehl|schlagen(?: \\p{L}+){0,4} fehl', 'broken'],
    ['(?:geht|startet|lädt|lädt|läuft|funktioniert|kommt|kompiliert|baut|reagiert|antwortet|erscheint|klappt|stimmt|stimmen|laden|laufen|funktionieren)(?: \\p{L}+){0,5} (?:nicht|nichts)(?: mehr)?', 'not working'],
    ['beheb~|behob~|reparier~|korrigier~|ausbesser~|lös~ (?:den|das|die|bitte)', 'fix'],
    ['langsam(?:er|e|en)?|ladezeit~|beschleunig~|schneller(?: machen)?|performanter|antwortzeit~', 'slow performance'],
    ['speicherleck~', 'memory leak'],
    ['abfrage~', 'query'],
    // Reading
    ['erklär~|beschreib~ (?:mir|kurz)', 'explain'],
    ['fass~(?: \\p{L}+){0,8} zusammen|zusammenfass~', 'summarize'],
    ['zeig(?:e|en)?(?: mir| uns)?', 'show me'],
    ['such(?:e|en|t)(?: (?:mir|bitte|alle|nach))?|such (?:mir|bitte|alle|nach)|such(?= (?:die|das|den|mal)(?![\\p{L}]))|finde', 'find'],
    ['(?:gib mir )?(?:einen |nen )?überblick', 'summarize'],
    ['warum|wieso|weshalb', 'why'],
    ['was(?= (?:ist|sind|macht|machen|bedeutet|heißt|passiert|steht|genau)(?![\\p{L}]))', 'what'],
    ['wo(?= (?:ist|sind|wird|werden|steht|stehen|finde|liegt|kommt)(?![\\p{L}]))', 'where'],
    ['wie(?= (?:ist|sind|wird|werden|funktioniert|geht|macht)(?![\\p{L}]))', 'how is'],
    ['welche[rsnm]?', 'which'],
    ['recherchier~|recherche~|find~ heraus|marktanalyse~|untersuch~', 'research'],
    // Small edits
    ['benenn~(?: [\\p{L}\\p{N}_.`"\'-]+){1,10} um|umbenenn~|umbenannt', 'rename'],
    ['(?:tipp|schreib|rechtschreib)fehler~', 'typo'],
    ['formulier~(?: \\p{L}+){0,8} um|umformulier~|formulierung~|wortlaut', 'wording'],
    ['formatier~', 'formatting'],
    // Writing
    ['(?:schreib~|verfass~|erstell~|mach~)(?: mir| uns| bitte| mal)* (?:eine? |die |ne )?(?:kurze |neue )?doku(?:mentation)?', 'write the documentation'],
    ['(?:schreib~|verfass~|erstell~|mach~)(?: mir| uns| bitte| mal)* (?:eine?n? |die |das |den |ne )?(?:kurze[ns]? |neue[ns]? )?(?:doku(?:mentation)?|anleitung|bericht|mail|e-mail|beitrag|artikel|brief|angebot|zusammenfassung|readme|text|blogpost|vorschlag|entwurf)', 'write a document'],
    ['doku(?:mentation|mentier~)?', 'documentation'],
    ['kommentar~|kommentier~', 'comments'],
    ['änderungsprotokoll', 'changelog'],
    // Building
    ['(?:schreib~|ergänz~|erstell~)(?: mir| bitte| noch| mal)* (?:unit-? ?|integrations-? ?|e2e-? ?)?tests?', 'write tests'],
    ['testabdeckung', 'test coverage'],
    ['(?:lass~|führ~)(?: \\p{L}+){0,4} tests?(?: \\p{L}+){0,2} (?:laufen|aus)|tests? (?:laufen lassen|ausführen)', 'run the tests'],
    ['führ~(?: \\p{L}+){1,6} aus', 'run the script'],
    ['räum~(?: \\p{L}+){0,5} auf|aufräum~|vereinfach~|aufteil~|teil~(?: \\p{L}+){1,5} auf|umbau~|bau~(?: \\p{L}+){1,8} um|umstrukturier~', 'refactor'],
    ['(?:die )?(?:dependencies|packages|pakete|abhängigkeiten) (?:updaten|aktualisieren)|(?:update|aktualisiere?) (?:bitte |mal )?(?:die |alle )?(?:dependencies|packages|pakete|abhängigkeiten)', 'update the dependencies'],
    ['aktualisier~|updaten', 'update'],
    ['abhängigkeit~', 'the dependencies'],
    ['implementier~|umsetz~|setz~(?: \\p{L}+){1,6} um(?! \\d)', 'implement'],
    ['(?:füg~|bau~|richt~)(?: [\\p{L}\\p{N}_-]+){1,12} (?:hinzu|ein)|hinzufüg~|einbau~|einricht~|ergänz~', 'add'],
    ['erstell~|bau(?:e|en)?|anleg~|leg(?:e|en|t|(?= (?:bitte|mal|mir|die|das|den|eine?n?)(?![\\p{L}])))(?: \\p{L}+){1,6} an|programmier~|entwickl~', 'create'],
    ['schreib(?:e|en)?', 'write'],
    ['änder~|ersetz~|anpass~|pass(?:e|en|t|(?= (?:bitte|mal|mir|die|das|den)(?![\\p{L}])))(?: \\p{L}+){1,6} an', 'change'],
    ['entfern~|lösch~', 'remove'],
    ['veröffentlich~', 'publish'],
    ['bereitstell~|ausroll~|ausliefer~|deployen|deploye|deployt', 'deploy'],
    ['datenbank~', 'database'],
    ['tabelle~', 'table'],
    ['schnittstelle~', 'api'],
    ['schaltfläche~|knopf|knöpfe', 'button'],
    ['oberfläche~', 'ui'],
    ['funktion(?:en)?', 'function'],
    ['klassen?', 'class'],
    ['seite(?:n)?', 'page'],
    ['anwendung(?:en)?', 'app'],
    ['skripte?', 'script'],
    ['datei(?:en)?', 'file'],
    // Plans and joining words
    ['(?:mach~|erstell~)(?: mir| uns| bitte)* (?:erst(?:mal)? |zuerst )?einen plan|erst(?:mal)? planen|plan~ (?:das|erst)|schlag~(?: \\p{L}+){0,6} vor|vorschlag~|bevor du (?:anfängst|loslegst|was änderst|etwas änderst)', 'make a plan'],
    ['bitte', 'please'],
    ['kannst du|könntest du', 'can you'],
    ['und (?:jetzt|dann|danach)|jetzt|nun|danach|anschließend', 'now'],
    ['und', 'and'],
  ] as [string, string][]
).map(([list, english]) => [word(list), english])

/** A request with its German work words in English, for the reading rules only. */
export function inEnglish(text: string): string {
  // The request is at the start; a long paste behind it is not searched.
  let t = text.slice(0, 4000)
  for (const [re, english] of WORDS) t = t.replace(re, (_, ...groups: unknown[]) => english + groups.slice(0, -2).filter((x) => typeof x === 'string').map((x) => ` ${(x as string).trim()}`).join(''))
  return t + text.slice(4000)
}
